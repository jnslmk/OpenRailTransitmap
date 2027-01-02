import { stationToPlace, type LineRecord, type Registry, type StationRecord } from './registry.ts';
import { mountLocationHeading } from './location-heading.ts';
import { icon } from './icons.ts';
import maplibregl, {
  Map as MLMap,
  type GeoJSONSource,
  type MapGeoJSONFeature,
  type ExpressionSpecification,
  type LineLayerSpecification,
} from 'maplibre-gl';
import { railTilePrefetch } from './rail-tile-prefetch.ts';
import type { StationIndexEntry } from '../shared/station-index.ts';
import { createStationIndexLoader } from './station-index.ts';
import 'maplibre-gl/dist/maplibre-gl.css';

import { isBusMode, LNVG, MODES, MODE_SPECS, textOn, type Mode } from '../shared/lnvg.ts';
import {
  buildStyle,
  RAIL_MAP_OPTIONS,
  selectionOpacity,
  collapsedOpacity,
  ROUTE_FRAMES,
  routeLayerId,
  taperFrame,
  LD_EXPANDED_SUFFIX,
  highlightOpacity,
  servedByModes,
  routeBadgeFilter,
  collapsedBadgeFilter,
  STATION_FILTERS,
  HOVER_OVERLAY_MINZOOM,
  STOP_MARK_LAYERS,
  CLOSURE_LAYER_IDS,
  CLOSURE_MINZOOM,
  CLOSURE_HIT_LAYER_IDS,
  FONT_MEDIUM,
  FONT_BOLD,
  BASEMAP_RAIL_MAIN_COLOR,
  PLAN_BASEMAP_RAIL_MAIN_COLOR,
  CITY_LABEL_TEXT_COLOR,
  CITY_LABEL_HALO_COLOR,
  CITY_LABEL_OPACITY,
  PLAN_CITY_LABEL_TEXT_COLOR,
  PLAN_CITY_LABEL_HALO_COLOR,
  PLAN_CITY_LABEL_OPACITY,
  cityLabelFilter,
} from './style.ts';
import { registerPillImages } from './stopmarks.ts';
import {
  normalizeSelection,
  readState,
  writeState,
  type ViewState,
  type ChromeMode,
  type Tab,
} from './state.ts';
import { noteTexts, t } from './strings.ts';
import { stationSearchKey } from './station-search.ts';
import {
  renderChrome,
  creditsMetaHtml,
  renderLinePanel,
  renderClosurePanel,
  renderDisruptionPanel,
  setDisruptions,
  renderStationPanel,
  renderStationFacilities,
  updateDepartureScores,
  stationServicePosition,
  restoreStationServicePosition,
  type StationServicePosition,
  setStatus,
  compareLines,
  isPhoneSheetTall,
  resetSheetHeight,
  syncSheetHandle,
  setVisibleModes,
  unpinModes,
  setDbLiveAttributionUsed,
  setLiveAttributionUsed,
  setVisibleLines,
  setCoverage,
  setCoverageLoading,
  setScoresPending,
  syncLineControls,
  setPunctualityAttributionUsed,
  setVisibleClosures,
  setVisibleOperators,
  setOperatorLogos,
  setClosureDay,
  setClosureAttributionUsed,
  setCoachAttributionUsed,
  setBusAttributionUsed,
  setBikeRoutingAttributionUsed,
  setRoutingAttributionUsed,
} from './ui.ts';
import {
  setPlannerPlace,
  PHONE,
  planAlternative,
  setPlannerPunctuality,
  setPlannerPunctualityPending,
  restorePlannerResult,
  selectPlannerItinerary,
  setPlannerLinked,
  formatDuration,
  focusPlannerPart,
  type PlannerHost,
  type AlternativeItinerary,
} from './planner.ts';
import { boardRows, liveBoard } from './db-live.ts';
import { nameIsShared, setNearbyStations, stationsNear } from './iris.ts';
import {
  BIKE_MODES,
  placeFromLonLat,
  reverseGeocode,
  type Itinerary,
  type Place,
} from './routing.ts';
import type { TimetableStation } from './timetable.ts';
import {
  journeyView,
  snappedLegPaths,
  legOverlapOffsets,
  distinctCorridorStretch,
  pathMidpoint,
  pathLength,
  stationKey,
  resolvePlaceName,
  BIKE_LEG_COLOUR,
  type JourneyFocus,
  type Interchange,
} from './itinerary.ts';
import {
  placeLabels,
  spacedJourneyStops,
  suppressedCityNames,
  type Box,
  type NamedPoint,
} from './map-labels.ts';
import { changeMinutes, shorterThanWalk } from './journey-compare.ts';
import { walkMinutes } from './journey-status.ts';
import { labelControls, ZoomReadoutControl, DEBUG } from './controls.ts';
import { inspectorPadding, mountRail } from './rail.ts';
import {
  departureUnconfirmed,
  fetchDepartures,
  LiveDataError,
  resolveBusStopId,
  type Departure,
} from './live.ts';
import { LIVE_TRAIN_CAPSULES, mountLiveTrains } from './live-trains.ts';
import { trainBadgeLookup } from './train-line-style.ts';
import {
  loadLongDistanceScores,
  loadPunctuality,
  loadScores,
  prefetchPunctuality,
} from './punctuality.ts';
import { scoresNeeded } from './journey-reliability.ts';
import { lineFile } from '../shared/line-file.ts';
import { normaliseLineRef } from '../shared/line-ref.ts';
import { loadLogos } from './logos.ts';
import { readDiversions } from '../shared/construction.ts';
import { servicePlan } from './service-plans.ts';
import { drawConstruction, type Departure as ConstructionDeparture } from './construction.ts';
import { parseClosure, formatDate, type ClosureRecord } from './closures.ts';
import {
  DISRUPTION_HIT_LAYER_IDS,
  DISRUPTION_LAYER_IDS,
  DISRUPTION_SOURCE,
  disruptionFeatures,
  disruptionLayers,
  inBounds as disruptionInBounds,
  matchAffectedLines,
  watchDisruptions,
  type DisruptionReading,
} from './disruptions.ts';
import { fetchStationFacilities } from './station-facilities.ts';
import { findStationHit, resolveStationOrClosure, stopNameOf } from './hover.ts';
import {
  operatorExpression,
  operatorKey,
  withOperator,
  operatorShown,
  normalizeOperatorName,
  drawsEveryOperator,
} from './operators.ts';
import { installRailTapers } from './rail-tapers.ts';
import { renderTimetable } from './timetable-view.ts';
import './styles.css';

/** Vite injects the Pages sub-path here; ensures tile/glyph URLs resolve. */
const BASE = import.meta.env.BASE_URL;

/**
 * Every expression this app hands to the style is its own build output, so the
 * validator has nothing to catch; it only costs time, and on a filter that
 * names a thousand stations or operators it is the larger part of a toggle.
 */
const NO_VALIDATE = { validate: false } as const;

async function main() {
  const railTiles = railTilePrefetch(`pmtiles://${BASE}tiles/rail.pmtiles`, [
    `pmtiles://${BASE}tiles/bus.pmtiles`,
  ]);
  maplibregl.addProtocol('pmtiles', railTiles.tile);
  // MapLibre parses every tile on one worker unless told otherwise, and this
  // style asks a lot of each tile: both basemap and rail tiles arrive together
  // during a pan, so give 4-core phones 3 workers and larger devices up to 4.
  maplibregl.setWorkerCount(Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)));

  // Asked for before anything else so the request is already in flight while
  // the bundle finishes evaluating; see where it is awaited.
  const timetableRequest = fetch(BASE + 'diversions.json', { signal: AbortSignal.timeout(8000) })
    .then(async (r) => readDiversions(r.ok ? await r.json() : null))
    .catch(() => readDiversions(null));
  let timetable: ReturnType<typeof readDiversions> | undefined;
  const registryRequest = fetch(`${BASE}lines.json`).then((r) => r.json() as Promise<Registry>);

  const initial = { center: [9.73, 52.63] as [number, number], zoom: 7 };
  const state: ViewState = readState(initial);
  const requestedPlan = new URLSearchParams(location.search).get('diversion');
  // Before the map is constructed, so it measures the final container size.
  applyChromeClasses();

  // Awaited before the map exists, not after: the filters, visibility and
  // selection the URL asks for are applied to the style as soon as it loads,
  // which only works if they are known by then. Applied later - on `load`, as
  // this once did - they change layers the tiles are already parsed for, and
  // every rail tile is parsed a second time.
  const registry = await registryRequest;
  const byId = new Map(registry.lines.map((l) => [l.id, l]));
  const busLineBounds = new Map<string, [number, number, number, number]>();
  let busRegistryPromise: Promise<void> | null = null;
  let busRegistryLoaded = false;

  const loadBusRegistry = (): Promise<void> => {
    if (busRegistryPromise) return busRegistryPromise;
    busRegistryPromise = fetch(`${BASE}bus-lines.json`, { signal: AbortSignal.timeout(10000) })
      .then(async (r) => {
        if (!r.ok) return;
        const data = (await r.json()) as {
          lines?: (LineRecord & { bbox?: [number, number, number, number] })[];
        };
        if (!Array.isArray(data.lines)) return;
        for (const line of data.lines) {
          if (byId.has(line.id)) continue;
          const { bbox, ...rec } = line;
          byId.set(rec.id, rec);
          registry.lines.push(rec);
          if (bbox) busLineBounds.set(rec.id, bbox);
        }
        busRegistryLoaded = true;
      })
      .catch(() => {});
    return busRegistryPromise;
  };

  if (
    state.selected &&
    (state.selected.startsWith('bustrunk|') || state.selected.startsWith('bus|'))
  ) {
    await loadBusRegistry();
  } else if (state.zoom >= 10) {
    // Direct z10+ visits can click a bus route or stop before the first `idle`
    // legend refresh completes, so start loading bus metadata right away.
    void loadBusRegistry();
  }
  if (normalizeSelection(state, byId)) writeState(state);

  // Load the nationwide index when a feature needs it. Ordinary map visits
  // can read stations from their tiles. It comes in two files (see
  // shared/station-index.ts): a search has what it shows after the first.
  let searchData: StationIndexEntry[] = [];
  let stationData: StationIndexEntry[] = [];
  let trainBadgeFor: ReturnType<typeof trainBadgeLookup> | undefined;
  let stationIndex = new Map<string, StationIndexEntry>();
  let mapCreated = false;
  let searchReady = false;
  const { loadSearch: loadStationSearch, loadIndex: loadStationIndex } = createStationIndexLoader({
    base: BASE,
    onSearchLoaded: (rows) => {
      searchData = rows;
    },
    onSearchSettled: () => {
      searchReady = true;
    },
    onIndexLoaded: (data) => {
      stationData = data;
      trainBadgeFor = undefined;
      stationIndex = new Map(data.map((st) => [st.id, st]));
      if (mapCreated && !drawsEveryOperator(state.operators)) applyStationFilters();
    },
  });
  if (!drawsEveryOperator(state.operators)) await loadStationIndex();
  setNearbyStations(
    async (lon, lat) => {
      await loadStationIndex();
      return stationsNear(stationData, lon, lat);
    },
    async (station) => {
      await loadStationIndex();
      // Without the index nobody can tell.
      return !stationData.length || nameIsShared(stationData, station);
    },
  );

  const coarsePointer = window.matchMedia('(hover: none)').matches;
  const map = new MLMap({
    container: 'map',
    trackResize: false, // The workspace observes the map box directly below.
    style: buildStyle({ base: BASE, hover: !coarsePointer }),
    center: state.center,
    zoom: state.zoom,
    ...RAIL_MAP_OPTIONS,
    attributionControl: false,
  });
  railTiles.attach(map);
  mapCreated = true;

  // Paint and layout changes skip the validator for the reason `NO_VALIDATE`
  // gives; a line selection alone makes a hundred of them.
  const setPaint = (id: string, name: string, value: unknown) =>
    map.setPaintProperty(id, name, value, NO_VALIDATE);
  const setLayout = (id: string, name: string, value: unknown) =>
    map.setLayoutProperty(id, name, value, NO_VALIDATE);

  // The station marks are bars of arbitrary length, so they are images rather
  // than a primitive, drawn on demand. Registered before anything renders.
  registerPillImages(map);

  // --- map chrome -----------------------------------------------------------

  let lastVisible: ChromeMode = state.chrome === 'hidden' ? 'full' : state.chrome;
  /**
   * The sheet size a selection interrupted. Map-only, and the folded peek, are
   * states the reader chose; opening a panel folds the slot out just enough to
   * be usable, and Back puts it back the way it was found - unless they changed
   * the size themselves in the meantime, which is what `setChrome` clearing
   * this records.
   */
  let chromeBeforeSelection: ChromeMode | null = null;

  function applyChromeClasses() {
    document.body.classList.toggle('tab-plan', state.tab === 'plan');
    document.body.classList.toggle('chrome-hidden', state.chrome === 'hidden');
    document.body.classList.toggle('sheet-collapsed', state.chrome === 'peek');
    document.body.classList.toggle('sheet-expanded', state.chrome === 'expanded');
  }

  function setChrome(mode: ChromeMode) {
    if (state.chrome === mode) return;
    // Any deliberate size change voids a pending Back restore.
    chromeBeforeSelection = null;
    state.chrome = mode;
    if (mode === 'full' || mode === 'expanded') lastVisible = mode;
    applyChromeClasses();
    rail.sync();
    syncSheetHandle(mode);
    // The sheet and the inspector both change the canvas box.
    map.resize();
    persist();
  }

  /** Collapse to map-only, or come back to whatever fold the sheet was left at. */
  function setHidden(hidden: boolean) {
    if (hidden !== (state.chrome === 'hidden')) setChrome(hidden ? 'hidden' : lastVisible);
  }

  const rail = mountRail(document.querySelector<HTMLElement>('.rail-resizer')!, {
    isHidden: () => state.chrome === 'hidden',
    setHidden,
    // A resize voids a pending Back restore, as any other size change does.
    onResize: () => {
      chromeBeforeSelection = null;
    },
  });

  // Keep the workspace above the keyboard. A visual viewport scroll can change
  // its offset without changing its size, so leave the canvas alone on scroll.
  function syncViewportHeight() {
    const height = window.visualViewport?.height;
    if (height) document.documentElement.style.setProperty('--app-height', `${height}px`);
    syncSheetHandle(state.chrome);
  }
  // Sheet and rail resizing can change the map box independently of the
  // viewport. Resize clears the canvas, so redraw it before the browser paints.
  new ResizeObserver(() => map.resize().redraw()).observe(map.getContainer());
  window.visualViewport?.addEventListener('resize', syncViewportHeight);
  window.addEventListener('resize', syncViewportHeight);
  syncViewportHeight();

  const geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserLocation: true,
    showAccuracyCircle: true,
  });
  const transitousAttribution = document.createElement('span');
  transitousAttribution.hidden = true;
  transitousAttribution.innerHTML = '<a href="https://transitous.org/sources/">Transitous</a>';
  const brouterAttribution = document.createElement('span');
  brouterAttribution.hidden = true;
  brouterAttribution.innerHTML =
    '<a href="https://brouter.de" title="Bike routing by BRouter (MIT) using OpenStreetMap (ODbL)">BRouter</a>';
  let routingUsed = false;
  // VBN's licence asks for its name wherever its delays move a tram.
  const vbnAttribution = document.createElement('span');
  vbnAttribution.hidden = true;
  // Short enough for a phone; the licence is spelled out under Credits.
  vbnAttribution.innerHTML =
    '<a href="https://creativecommons.org/licenses/by-sa/4.0/" title="Tram delays: VBN, CC BY-SA 4.0">VBN</a>';
  const liveTrains = mountLiveTrains(
    map,
    state.modes,
    () => state.tab === 'explore',
    (train) => {
      const badge = (trainBadgeFor ??= trainBadgeLookup(registry.lines, stationData))(train);
      const line = badge.lineId ? byId.get(badge.lineId) : undefined;
      return line && !operatorShown(state.operators, line.operator) ? null : badge;
    },
    (visible) => {
      transitousAttribution.hidden = !visible && !routingUsed;
      if (visible) void loadStationIndex();
      else vbnAttribution.hidden = true;
    },
    () => markDbLiveUsed(),
    (visible) => {
      vbnAttribution.hidden = !visible;
      // The full credit joins the others; declared further down.
      if (visible) credit('vbn');
    },
  );
  map.addControl(geolocate, 'bottom-right');
  mountLocationHeading(map, geolocate);
  geolocate.on('error', (e: GeolocationPositionError) => {
    setStatus(e?.code === 1 ? t().locateDenied : t().locateError);
  });

  // The compass doubles as the reset: a two-finger twist is easy to trigger by
  // accident on a phone, and clicking it puts the map back to north-up.
  map.addControl(
    new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }),
    'bottom-right',
  );
  // The compass shows only while there is something for it to undo.
  const markTurned = () => {
    const turned = map.getBearing() !== 0 || map.getPitch() !== 0;
    // It hides once north is back, and must not take the keyboard with it.
    // Map-only view keeps the compass, so focus stays on it there.
    if (
      !turned &&
      !document.body.classList.contains('chrome-hidden') &&
      document.activeElement?.classList.contains('maplibregl-ctrl-compass')
    )
      map.getCanvas().focus({ preventScroll: true });
    map.getContainer().classList.toggle('map-turned', turned);
  };
  map.on('rotate', markTurned);
  map.on('pitch', markTurned);
  // A shared link can open the map already turned.
  markTurned();
  // Debugging only: the zoom thresholds this map is built out of - stop tiers,
  // the bar changeover, closure tiers - can only be adjusted by someone who can
  // see the zoom while adjusting them.
  if (DEBUG) map.addControl(new ZoomReadoutControl(), 'bottom-left');

  const attribution = document.createElement('div');
  attribution.className = 'maplibregl-ctrl map-credits';
  attribution.innerHTML = `
    <span>© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a><span class="map-credits-long"> contributors</span></span>
    <details>
      <summary>Credits</summary>
      <div class="map-credits-sources">
        <p>Map data: © OpenStreetMap contributors, <a href="https://opendatacommons.org/licenses/odbl/">ODbL</a></p>
        <p>Basemap: <a href="https://openfreemap.org/">OpenFreeMap</a>, <a href="https://openmaptiles.org/">OpenMapTiles</a></p>
        <p>Map rendering: <a href="https://maplibre.org/">MapLibre</a></p>
        <p>Contact: <a href="https://github.com/jnslmk/OpenRailTransitmap/issues">Project issue tracker</a></p>
        ${creditsMetaHtml(registry)}
      </div>
    </details>`;
  map.addControl(
    {
      onAdd: () => attribution,
      onRemove: () => attribution.remove(),
    },
    'bottom-right',
  );
  const credits = attribution.querySelector('details')!;
  attribution.insertBefore(transitousAttribution, credits);
  attribution.insertBefore(brouterAttribution, credits);
  attribution.insertBefore(vbnAttribution, credits);
  credits.classList.add('map-credits-more');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && credits.open) {
      credits.open = false;
      credits.querySelector('summary')?.focus();
      e.preventDefault();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!credits.contains(e.target as Node)) credits.open = false;
  });
  credits.addEventListener('focusout', (e) => {
    if (!credits.contains(e.relatedTarget as Node | null)) credits.open = false;
  });
  const sources = attribution.querySelector('.map-credits-sources')!;

  // Credits are earned once data is shown; adding one leaves the disclosure alone.
  const earned = new Set<
    | 'live'
    | 'dbLive'
    | 'punctuality'
    | 'closures'
    | 'disruptions'
    | 'coach'
    | 'bus'
    | 'vbn'
    | 'bikeRouting'
  >();

  function credit(
    source:
      | 'live'
      | 'dbLive'
      | 'punctuality'
      | 'closures'
      | 'disruptions'
      | 'coach'
      | 'bus'
      | 'vbn'
      | 'bikeRouting',
  ) {
    if (earned.has(source)) return;
    earned.add(source);
    const s = t();
    const credits = {
      live: s.liveAttribution,
      dbLive: s.dbLiveAttribution,
      punctuality: s.punctualityAttribution,
      closures: s.closureAttribution,
      disruptions: s.disruptions.attribution,
      coach: s.coachAttribution,
      bus: s.busAttribution,
      vbn: s.vbnAttribution,
      bikeRouting: s.planBikeAttribution,
    };
    const row = document.createElement('p');
    row.innerHTML = credits[source];
    const meta = sources.querySelector('.map-credits-meta');
    if (meta) sources.insertBefore(row, meta);
    else sources.appendChild(row);
  }

  function markLiveDataUsed() {
    credit('live');
    setLiveAttributionUsed();
  }

  function markDbLiveUsed() {
    credit('dbLive');
    setDbLiveAttributionUsed();
  }
  labelControls();

  // --- selection & filtering ------------------------------------------------

  let hoveredLine: string | null = null;
  /** Opacity of the rest of the network while one line is hovered. */
  const HOVER_DIM = 0.45;
  const longDistanceIds = registry.lines.filter((l) => l.mode === 'longdistance').map((l) => l.id);

  /**
   * How loudly the network paints.
   *
   * A drawn itinerary needs the network behind it quietened, or the route
   * disappears into the corridor it runs along - but only while the planner is
   * the tab in front. Switch back to Explore and the network comes up again
   * with the journey still drawn over it, because the map is one map and the
   * tab is only which half of the sidebar is showing.
   */
  let clearTrace: (() => void) | null = null;
  let removeExample: (() => void) | undefined;
  function resetTrace() {
    removeExample?.();
    removeExample = undefined;
    if (!clearTrace) return;
    clearTrace();
    clearTrace = null;
    applyRouteEmphasis();
  }
  const planFocusActive = () => Boolean(shownItinerary && state.tab === 'plan');
  const quietFactor = () => (clearTrace ? 0.23 : planFocusActive() ? 0 : 1);

  function routeOpacity(): number | ExpressionSpecification {
    const quiet = quietFactor();
    if (state.selected) return ['*', selectionOpacity(state.selected, 1, 0.1), quiet];
    return quiet;
  }

  /** Opacity that follows a feature's `dim` state without its expression ever changing. */
  const byDimState = (base: number): ExpressionSpecification => [
    'case',
    ['boolean', ['feature-state', 'dim'], false],
    base * HOVER_DIM,
    base,
  ];

  /**
   * Band, taper and casing opacity: the paint a hover dims when nothing is
   * selected.
   *
   * A hover may only switch between constants, or go through feature-state:
   * MapLibre repaints those at once, whereas swapping a per-feature expression
   * re-parses every rail tile. Long-distance bands need their stack count to
   * dim correctly, so they keep one expression and follow the `dim` state that
   * `setHoveredLine` puts on every long-distance line but the hovered one.
   */
  function applyBandOpacity() {
    const quiet = quietFactor();
    const dimmed = dimApplied && !state.selected && quiet === 1;
    const stroke = dimmed ? HOVER_DIM : routeOpacity();
    const casing: number | ExpressionSpecification = state.selected
      ? ['*', selectionOpacity(state.selected, 0.85, 0.08), quiet]
      : 0.85 * quiet;
    const filteredOperators = !drawsEveryOperator(state.operators);
    for (const mode of MODES) {
      const collapsed = mode === 'longdistance' && !filteredOperators;
      let strokeValue = stroke;
      let casingValue: number | ExpressionSpecification = casing;
      if (collapsed) {
        const resting = !state.selected && quiet === 1;
        strokeValue = resting ? byDimState(1) : routeOpacity();
        casingValue = resting ? byDimState(0.85) : casing;
      } else if (dimmed) {
        casingValue = 0.85 * HOVER_DIM;
      }
      for (const prefix of ['route', 'taper'] as const) {
        const id = `${prefix}-${mode}`;
        // A merged stripe is many strokes in one place: correct their compositing.
        const stroked = collapsed ? collapsedOpacity(strokeValue) : strokeValue;
        const cased = collapsed ? collapsedOpacity(casingValue) : casingValue;
        if (map.getLayer(id)) setPaint(id, 'line-opacity', stroked);
        if (map.getLayer(`${id}-casing`)) setPaint(`${id}-casing`, 'line-opacity', cased);
        // The expanded copy has one stroke per line, so no correction applies.
        const copy = routeLayerId(prefix, mode, 'expanded');
        if (map.getLayer(copy)) setPaint(copy, 'line-opacity', strokeValue);
        if (map.getLayer(`${copy}-casing`)) setPaint(`${copy}-casing`, 'line-opacity', casingValue);
      }
    }
  }

  /** Repaint route line/casing/highlight/badge opacity without touching sidebar panels. */
  function applyRouteEmphasis() {
    const op = routeOpacity();
    const quiet = quietFactor();
    const hl =
      shownItinerary && state.tab === 'plan'
        ? ['*', highlightOpacity(state.selected), 0.14]
        : highlightOpacity(state.selected);
    for (const mode of MODES) {
      for (const prefix of ['route', 'taper'] as const) {
        const cap = state.selected || quiet < 1 ? 'butt' : 'round';
        for (const suffix of ['', '-casing']) {
          const id = `${prefix}-${mode}${suffix}`;
          if (map.getLayer(id)) setLayout(id, 'line-cap', cap);
          const copy = `${prefix}-${mode}${LD_EXPANDED_SUFFIX}${suffix}`;
          if (map.getLayer(copy)) setLayout(copy, 'line-cap', cap);
        }
      }
    }
    applyBandOpacity();
    // A hovered line's badge stays readable through a selection's dimming.
    // With nothing selected every badge stays: dimming them too would mean
    // touching the state of every line each time a hover starts or ends.
    const badgeOp: number | ExpressionSpecification = state.selected
      ? ['case', ['boolean', ['feature-state', 'hover'], false], quiet, op]
      : op;
    if (map.getLayer('route-badges')) {
      setPaint('route-badges', 'text-opacity', badgeOp);
    }
    if (map.getLayer('bus-route-badges')) {
      setPaint('bus-route-badges', 'text-opacity', badgeOp);
    }
    if (map.getLayer('ld-count-badges')) {
      setPaint('ld-count-badges', 'text-opacity', badgeOp);
    }
    applyFocusLayers(op, hl, quiet >= 1);
    applyPlanMapHierarchy();
  }

  let cityFilterKey = '';
  let planRailMuted: boolean | null = null;
  let planCitiesMuted: boolean | null = null;

  /**
   * Collect the labeled stops of the shown journey so Plan mode can suppress
   * colliding basemap city labels underneath them.
   */
  function shownJourneyStopPoints(): NamedPoint[] {
    const points: NamedPoint[] = [];
    for (const f of visibleItineraryData.features) {
      if (f.geometry.type !== 'Point') continue;
      const kind = String(f.properties?.kind ?? '');
      if (kind !== 'origin' && kind !== 'dest' && kind !== 'change' && kind !== 'stop') continue;
      const label = String(f.properties?.label ?? '')
        .split('\n')[0]
        .trim();
      if (!label) continue;
      points.push({ name: label, at: f.geometry.coordinates as [number, number] });
    }
    return points;
  }

  /**
   * Quiet basemap rails and unrelated city/town labels strictly while an
   * itinerary is drawn in Plan mode, and suppress city labels that collide with
   * the journey's own stops. Explore mode stays completely unchanged.
   */
  function applyPlanMapHierarchy() {
    const active = planFocusActive();
    if (map.getLayer('basemap-rail-main-base') && planRailMuted !== active) {
      planRailMuted = active;
      setPaint(
        'basemap-rail-main-base',
        'line-color',
        active ? PLAN_BASEMAP_RAIL_MAIN_COLOR : BASEMAP_RAIL_MAIN_COLOR,
      );
    }
    if (!map.getLayer('city-labels')) return;
    if (planCitiesMuted !== active) {
      planCitiesMuted = active;
      setPaint(
        'city-labels',
        'text-color',
        active ? PLAN_CITY_LABEL_TEXT_COLOR : CITY_LABEL_TEXT_COLOR,
      );
      setPaint(
        'city-labels',
        'text-halo-color',
        active ? PLAN_CITY_LABEL_HALO_COLOR : CITY_LABEL_HALO_COLOR,
      );
      setPaint(
        'city-labels',
        'text-opacity',
        active ? PLAN_CITY_LABEL_OPACITY : CITY_LABEL_OPACITY,
      );
    }
    let nextFilter: unknown = cityLabelFilter;
    let nextKey = 'explore';
    if (active) {
      const places = map.getSource('places')
        ? map
            .querySourceFeatures('places')
            .flatMap((f) =>
              f.geometry.type === 'Point' && typeof f.properties?.name === 'string'
                ? [{ name: f.properties.name, at: f.geometry.coordinates as [number, number] }]
                : [],
            )
        : [];
      const hidden = suppressedCityNames(shownJourneyStopPoints(), places);
      nextKey = `plan:${hidden.join('\0')}`;
      if (hidden.length) {
        nextFilter = ['all', cityLabelFilter, ['!', ['in', ['get', 'name'], ['literal', hidden]]]];
      }
    }
    if (nextKey !== cityFilterKey) {
      cityFilterKey = nextKey;
      map.setFilter('city-labels', nextFilter as never, NO_VALIDATE);
    }
  }

  /**
   * The selected line, redrawn with round caps over the butt-capped
   * network. Dimming switches the main layers to butt caps so translucent caps
   * cannot stack into knots; the focused line stays opaque, and without round
   * caps every seam along it would show as a white notch.
   */
  function applyFocusLayers(op: unknown, hl: unknown, enabled = true) {
    const ids = state.selected ? [state.selected] : [];
    const focused: ExpressionSpecification = ['in', ['get', 'line'], ['literal', ids]];
    const notTaper: ExpressionSpecification = ['!=', ['coalesce', ['get', 'taper'], 0], 1];
    for (const mode of MODES) {
      const visible = enabled && ids.length > 0 && state.modes.has(mode);
      for (const prefix of ['route', 'taper'] as const) {
        for (const frame of ROUTE_FRAMES) {
          const base = routeLayerId(prefix, mode, frame);
          const filter: ExpressionSpecification =
            prefix === 'route'
              ? ['all', ['==', ['get', 'mode'], mode], notTaper, focused]
              : ['all', taperFrame(mode, frame), focused];
          for (const [suffix, opacity] of [
            ['-focus-highlight', hl],
            ['-focus', op],
          ] as const) {
            const id = `${base}${suffix}`;
            if (!map.getLayer(id)) continue;
            setLayout(id, 'visibility', visible ? 'visible' : 'none');
            if (!visible) continue;
            map.setFilter(id, filter, NO_VALIDATE);
            setPaint(id, 'line-opacity', opacity);
          }
        }
      }
    }
  }

  function setLineState(id: string, patch: { hover?: boolean; dim?: boolean }) {
    if (id.startsWith('bustrunk|') || id.startsWith('bus|')) {
      if (map.getSource('bus')) {
        map.setFeatureState({ source: 'bus', sourceLayer: 'routes', id }, patch);
      }
      return;
    }
    map.setFeatureState({ source: 'rail', sourceLayer: 'routes', id }, patch);
    map.setFeatureState({ source: 'smooth-tapers', id }, patch);
  }

  function setHoveredLine(id: string | null) {
    // The bundle picker can outlive the filter that hid one of its lines.
    const line = id ? byId.get(id) : undefined;
    if (line && !(state.modes.has(line.mode) && operatorShown(state.operators, line.operator))) {
      id = null;
    }
    if (hoveredLine === id) return;
    const previous = hoveredLine;
    hoveredLine = id;
    if (previous) setLineState(previous, { hover: false, dim: dimApplied });
    if (id) setLineState(id, { hover: true, dim: false });
    updateHoverDim();
  }

  /** The hover layers draw nothing at width 0, so they are switched on by giving them one. */
  let hoverWidthsOn = false;
  function setHoverWidths(on: boolean) {
    if (on === hoverWidthsOn) return;
    hoverWidthsOn = on;
    for (const mode of MODES) {
      for (const prefix of ['route', 'taper'] as const) {
        for (const frameSuffix of ['', LD_EXPANDED_SUFFIX]) {
          for (const suffix of ['-highlight', '']) {
            const hover = `${prefix}-${mode}${frameSuffix}-hover${suffix}`;
            if (!map.getLayer(hover)) continue;
            const width = map.getPaintProperty(
              `${prefix}-${mode}${frameSuffix}-focus${suffix}`,
              'line-width',
            );
            setPaint(hover, 'line-width', on ? width : 0);
          }
        }
      }
    }
  }

  let dimApplied = false;
  let dimOutTimer = 0;
  const DIM_OUT_MS = 140;

  /**
   * Dimming the network is only done where the hovered line can be drawn back
   * over it: below the overlay's zoom, or without hover layers (a touch
   * screen), it would fade every line, the hovered one included.
   */
  const dimWanted = () =>
    hoveredLine !== null &&
    map.getZoom() >= HOVER_OVERLAY_MINZOOM &&
    !!map.getLayer('route-longdistance-hover');

  function updateHoverDim() {
    if (dimWanted()) {
      window.clearTimeout(dimOutTimer);
      dimOutTimer = 0;
      applyHoverDim();
      return;
    }
    // Keep the dimming through brief gaps between lines in a bundle.
    if (!dimApplied || dimOutTimer) return;
    dimOutTimer = window.setTimeout(() => {
      dimOutTimer = 0;
      applyHoverDim();
    }, DIM_OUT_MS);
  }

  // A zoom can carry the view across the overlay's zoom while a line is hovered.
  map.on('zoomend', updateHoverDim);

  function applyHoverDim() {
    const want = dimWanted();
    if (want === dimApplied) return;
    dimApplied = want;
    for (const other of longDistanceIds) {
      if (other !== hoveredLine) setLineState(other, { dim: want });
    }
    setHoverWidths(want);
    applyBandOpacity();
  }

  function applySelection(stationName?: string) {
    layoutAltLabels();
    syncLineControls();
    applyRouteEmphasis();
    applyStationFilters();
    // A closure or a station owns the column while it is open: repainting the
    // line panel under it would be a second answer to the same click.
    if (shownClosure || shownStation) return;
    const line = state.selected ? (byId.get(state.selected) ?? null) : null;
    if (line) refreshCoverage();
    renderLinePanel(line, {
      onClose: closeLine,
      stationName,
      onEvidence: (evidence) => {
        state.evidence = evidence;
        persist();
      },
      loadTimetable: (container, shown, stationOverride) => {
        // The anchor stop is picked from the line's stations, and a timetable
        // built from a list that has not arrived is cached as empty.
        void loadLineStations(shown).then((stations) => {
          if (!container.isConnected) return;
          renderTimetable(container, {
            line: shown,
            stations,
            everywhere: () => loadStationIndex().then(() => stationData),
            stationName: stationOverride ?? stationName,
            day: state.day,
            onDay: (day) => {
              state.day = day;
              persist();
            },
            onUsed: markLiveDataUsed,
            onDbLiveUsed: markDbLiveUsed,
          });
        });
      },
    });
  }

  let coverageRequested = false;
  let coverageRun = 0;
  /** Get the scores of the lines on screen: the open line's, or an open station's. */
  function refreshCoverage(retry = false) {
    if (!coverageRequested || retry) setCoverageLoading();
    coverageRequested = true;
    setScoresPending();
    const run = ++coverageRun;
    void loadPunctuality(BASE, retry).then(async (file) => {
      if (run !== coverageRun) return;
      if (!file) return setCoverage(null);
      markPunctualityUsed();
      setCoverage(file, true);
      const shown = shownStation
        ? shownStation.lines.map((line) => line.id)
        : state.selected
          ? [state.selected]
          : [];
      await loadScores(BASE, file, shown);
      if (run === coverageRun) setCoverage(file);
    });
    // The planner's scores come from the same files and failed with them.
    if (retry && journeys.length) {
      setPlannerPunctualityPending();
      void scoreJourneys(journeys);
    }
  }

  let journeyScoresRun = 0;
  let journeys: Itinerary[] = [];
  async function scoreJourneys(itineraries: Itinerary[]) {
    journeys = itineraries;
    const run = ++journeyScoresRun;
    const file = await loadPunctuality(BASE);
    if (file) {
      const needed = scoresNeeded(itineraries, file);
      await Promise.all([
        loadScores(BASE, file, needed.lines),
        needed.longDistance ? loadLongDistanceScores(BASE, file) : undefined,
      ]);
      markPunctualityUsed();
    }
    if (run === journeyScoresRun) setPlannerPunctuality(file);
  }

  type BoundsIndex = Record<string, [number, number, number, number]>;
  let boundsIndex: BoundsIndex | undefined;
  function inspectorOffset(): [number, number] {
    const { left, right } = inspectorPadding(map.getContainer());
    return [(left - right) / 2, 0];
  }

  function focusSearchResult(center: [number, number], minZoom: number, duration?: number) {
    const camera = { center, zoom: Math.max(map.getZoom(), minZoom), offset: inspectorOffset() };
    // In reduced motion flyTo falls back to jumpTo, which drops the offset.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      map.easeTo({ ...camera, duration: 0 });
    } else {
      map.flyTo(duration === undefined ? camera : { ...camera, duration });
    }
  }

  async function locateLine(line: LineRecord) {
    let bounds = busLineBounds.get(line.id);
    if (!bounds) {
      if (!boundsIndex) {
        const response = await fetch(`${BASE}line-bounds.json`, {
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(`Route bounds request failed (${response.status})`);
        boundsIndex = (await response.json()) as BoundsIndex;
      }
      bounds = boundsIndex[line.id];
    }
    if (!bounds || state.selected !== line.id) return false;
    if (isPhoneSheetTall()) {
      resetSheetHeight();
      setChrome('full');
      const app = document.getElementById('app')!;
      await Promise.allSettled(app.getAnimations().map((animation) => animation.finished));
      if (state.selected !== line.id) return false;
      map.resize();
    }
    const camera = map.cameraForBounds(bounds, {
      padding: inspectorPadding(map.getContainer(), 36),
      maxZoom: 14,
    });
    if (!camera?.center || camera.zoom === undefined) return false;
    map.easeTo({
      center: camera.center,
      zoom: Math.max(camera.zoom, MODE_SPECS[line.mode].minzoom),
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 450,
    });
    return true;
  }

  async function focusLineStation(line: LineRecord, stationName: string): Promise<boolean> {
    const onLine = await loadLineStations(line);
    if (state.selected !== line.id) return false;
    const norm = (n: string) =>
      n
        .trim()
        .toLowerCase()
        .replace(/\bhauptbahnhof\b/g, 'hbf');
    const want = norm(stationName);
    const match: { name: string; at: [number, number] } | undefined =
      onLine.find((st) => norm(st.name) === want) ??
      onLine.find((st) => {
        const candidate = norm(st.name);
        return candidate.length > 0 && (candidate.includes(want) || want.includes(candidate));
      }) ??
      // The scores can name a stop the map does not have on this line.
      (await loadStationIndex().then(() => stationData.find((st) => norm(st.name) === want)));
    if (state.selected !== line.id) return false;
    if (!match) return locateLine(line);
    if (isPhoneSheetTall()) {
      resetSheetHeight();
      setChrome('full');
      const app = document.getElementById('app')!;
      await Promise.allSettled(app.getAnimations().map((animation) => animation.finished));
      if (state.selected !== line.id) return false;
      map.resize();
    }
    map.easeTo({
      center: match.at,
      offset: inspectorOffset(),
      zoom: Math.max(map.getZoom(), Math.max(14, MODE_SPECS[line.mode].minzoom)),
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 450,
    });
    setStatus(match.name);
    return true;
  }

  /** The stations of one line, from its own file rather than the national index. */
  const lineStations = new Map<string, TimetableStation[]>();
  async function loadLineStations(line: LineRecord): Promise<TimetableStation[]> {
    const known = lineStations.get(line.id);
    if (known) return known;
    if (!stationData.length) {
      const file = await fetch(`${BASE}line-stations/${lineFile(line.id)}`, {
        signal: AbortSignal.timeout(10000),
      })
        .then((r) =>
          r.ok ? (r.json() as Promise<{ line: string; stations: TimetableStation[] }>) : null,
        )
        .catch(() => null);
      if (file?.line === line.id) {
        lineStations.set(line.id, file.stations);
        return file.stations;
      }
    }
    await loadStationIndex();
    return stationData
      .filter((st) => st.lines.includes(line.id))
      .map((st) => ({ ...st, lineCount: st.lines.length }));
  }

  /**
   * The delay data's CC BY 4.0 licence wants Deutsche Bahn credited on the map
   * itself, not only in the sidebar.
   */
  function markPunctualityUsed() {
    credit('punctuality');
    setPunctualityAttributionUsed();
  }

  /**
   * The construction plan is DB InfraGO's, published as information rather than
   * under an open licence, so it is credited wherever it is drawn. Unlike the
   * other two this is earned by the map painting a frame with closures in it
   * rather than by a click, since the overlay is on screen before anyone
   * touches it.
   */
  function markClosuresUsed() {
    credit('closures');
    setClosureAttributionUsed();
  }

  /**
   * FlixBus publishes its GTFS without a licence attached, so the operator is
   * credited whenever a line built from it is on screen. Earned off the legend
   * count rather than a click, for the same reason closures are: the coach
   * layer is drawn before anyone interacts with it.
   */
  function markCoachUsed() {
    credit('coach');
    setCoachAttributionUsed();
  }

  function markBusUsed() {
    credit('bus');
    setBusAttributionUsed();
  }

  /**
   * Which closure, if any, currently owns the detail panel. A closure and a
   * line cannot both own it, and this is what tells the two apart afterwards:
   * without it, closing the closure panel could not know whether to leave the
   * slot empty or hand it back to a line that was never deselected.
   */
  /** `shownClosure` for a live disruption, which shares the closure's slot. */
  const DISRUPTION_PANEL = 'disruption:';
  let shownClosure: string | null = null;
  /**
   * The station the inspector is showing, if any. Same role as `shownClosure`:
   * one of the three can own the column, and closing has to know which.
   */
  let shownStation: StationRecord | null = null;
  let stationRequest = 0;
  /** The whole record of a search result made before the index was complete. */
  function completeStation(partial: StationRecord): StationRecord {
    const found = stationData.find(
      (st) => st.name === partial.name && st.at[0] === partial.at[0] && st.at[1] === partial.at[1],
    );
    return found ? indexedStation(found, byId) : { ...partial, partial: false };
  }
  let returnStation: { station: StationRecord; services: StationServicePosition } | null = null;

  /**
   * Bring the chrome back within reach of a fresh selection.
   *
   * Map-only hides the inspector at every width, so a selection made there has
   * to reopen the chrome or it lands where nobody can see it. On a phone the
   * sheet comes back to the peek - controls and a summary naming what was
   * picked, one tap from opening - rather than unfolding the whole panel over
   * the map the reader asked to see; on desktop the drawer or wide columns come
   * back at their previous size. Back folds it away again.
   */
  function setTab(tab: Tab) {
    state.tab = tab;
    liveTrains.sync();
    renderChrome.rerender();
    rail.sync();
    syncSheetHandle(state.chrome);
    map.resize();
  }

  function revealSheet() {
    if (state.chrome === 'hidden') {
      const before = state.chrome;
      setChrome(window.matchMedia('(max-width: 820px)').matches ? 'peek' : lastVisible);
      chromeBeforeSelection = before;
      return;
    }
    if (state.chrome === 'peek' && state.tab === 'explore') {
      setChrome('full');
    }
  }

  /** Fold the sheet back to how the selection found it, if the reader has not moved it since. */
  function restoreSheet() {
    if (chromeBeforeSelection === null) return;
    const mode = chromeBeforeSelection;
    chromeBeforeSelection = null;
    setChrome(mode);
  }

  /**
   * The construction overlay is one visibility switch across all six of its
   * layers, not a data filter: what it hides is a whole annotation, and there
   * is nothing to keep on screen dimmed. Closing the panel with it is the same
   * reasoning as dropping a line selection when its mode is switched off - a
   * panel describing something the reader can no longer see is a dead end.
   */
  function applyClosures() {
    for (const id of CLOSURE_LAYER_IDS) {
      if (map.getLayer(id)) {
        setLayout(id, 'visibility', state.closures ? 'visible' : 'none');
      }
    }
    if (!state.closures && shownClosure && !shownClosure.startsWith(DISRUPTION_PANEL)) {
      closeClosure();
    }
    legendKey = '';
    cancelLegend();
    persist();
  }

  /**
   * Which stations the operator filter leaves standing. Built from the whole
   * station index, so it is kept for as long as the filter and the index are
   * the ones it was built from: a selection or a mode toggle asks for the
   * station filters again without having changed the operators.
   */
  let stationOperatorMemo: { key: string; size: number; filter: unknown } | null = null;
  function stationOperatorFilter(): unknown {
    if (drawsEveryOperator(state.operators)) return true;
    // Which stations an operator serves is only known from the index. Until it
    // is in, every station stays: the only other way, naming every visible line
    // in every station layer, held the map for seconds. `loadStationIndex`
    // applies the filters again when it arrives.
    if (!stationData.length) return true;
    const key = operatorKey(state.operators);
    if (
      stationOperatorMemo &&
      stationOperatorMemo.key === key &&
      stationOperatorMemo.size === stationData.length
    ) {
      return stationOperatorMemo.filter;
    }
    const shownLines = new Set(
      registry.lines
        .filter((line) => operatorShown(state.operators, line.operator))
        .map((line) => line.id),
    );
    let filter: unknown;
    if (!shownLines.size) filter = false;
    else {
      // List whichever side is shorter. The filter is copied to every station
      // layer and then to every worker, and a literal naming ten thousand
      // stations is most of what an operator toggle used to cost.
      const shown: string[] = [];
      const hidden: string[] = [];
      for (const st of stationData) {
        (st.lines.some((id) => shownLines.has(id)) ? shown : hidden).push(st.id);
      }
      const id: unknown = ['to-string', ['coalesce', ['get', 'station'], ['get', 'id']]];
      filter =
        shown.length <= hidden.length
          ? ['in', id, ['literal', shown]]
          : ['!', ['in', id, ['literal', hidden]]];
    }
    stationOperatorMemo = { key, size: stationData.length, filter };
    return filter;
  }

  function applyStationFilters() {
    const served = servedByModes([...state.modes]);
    // Match complete comma-delimited ids, so RB4 cannot also match RB47.
    const selected = state.selected
      ? ['in', `,${state.selected},`, ['concat', ',', ['get', 'lines'], ',']]
      : true;
    const operatorFilter = stationOperatorFilter();
    for (const [id, base] of Object.entries(STATION_FILTERS)) {
      map.setFilter(
        id,
        [
          'all',
          base,
          served,
          selected,
          operatorFilter,
          !(shownItinerary && state.tab === 'plan'),
        ] as never,
        NO_VALIDATE,
      );
    }
  }

  function applyFilters() {
    liveTrains.sync();
    if (normalizeSelection(state, byId)) applySelection();
    else syncLineControls();
    for (const mode of MODES) {
      const on = state.modes.has(mode);
      for (const prefix of ['route', 'taper'] as const) {
        for (const frame of ROUTE_FRAMES) {
          const base = routeLayerId(prefix, mode, frame);
          for (const suffix of ['', '-casing', '-hover', '-hover-highlight']) {
            const id = base + suffix;
            if (map.getLayer(id)) setLayout(id, 'visibility', on ? 'visible' : 'none');
          }
        }
      }
    }
    applyRouteEmphasis();
    // Operator is a data-driven filter rather than a layer toggle.
    const byOperator = operatorExpression(
      state.operators,
      registry.lines.map((line) => line.operator),
    );
    const modeFilter = routeBadgeFilter([...state.modes]);
    const busModeFilter = routeBadgeFilter([...state.modes].filter(isBusMode));
    setLayout(
      'ld-count-badges',
      'visibility',
      state.modes.has('longdistance') && drawsEveryOperator(state.operators) ? 'visible' : 'none',
    );
    const countFilter = collapsedBadgeFilter();
    map.setFilter(
      'ld-count-badges',
      (byOperator ? ['all', countFilter, byOperator] : countFilter) as never,
      NO_VALIDATE,
    );
    map.setFilter(
      'route-badges',
      (byOperator ? ['all', modeFilter, byOperator] : modeFilter) as never,
      NO_VALIDATE,
    );
    if (map.getLayer('bus-route-badges')) {
      const hasBusMode = [...state.modes].some(isBusMode);
      setLayout('bus-route-badges', 'visibility', hasBusMode ? 'visible' : 'none');
      if (hasBusMode) {
        map.setFilter(
          'bus-route-badges',
          (byOperator ? ['all', busModeFilter, byOperator] : busModeFilter) as never,
          NO_VALIDATE,
        );
      }
    }

    const notTaper: unknown[] = ['!=', ['coalesce', ['get', 'taper'], 0], 1];
    for (const mode of MODES) {
      const isMode: unknown[] = ['==', ['get', 'mode'], mode];
      const routeFilter = (
        byOperator ? ['all', isMode, notTaper, byOperator] : ['all', isMode, notTaper]
      ) as never;
      // The highlight layer under it is deliberately left on the mode alone:
      // it is what the operator panel counts, and a list of operators that
      // dropped the ones it had filtered out could not switch them back on.
      map.setFilter(`route-${mode}`, routeFilter, NO_VALIDATE);
      if (map.getLayer(`route-${mode}-casing`)) {
        map.setFilter(`route-${mode}-casing`, routeFilter, NO_VALIDATE);
      }
      const expanded = routeLayerId('route', mode, 'expanded');
      for (const id of [expanded, `${expanded}-casing`]) {
        if (map.getLayer(id)) map.setFilter(id, routeFilter, NO_VALIDATE);
      }
      for (const frame of ROUTE_FRAMES) {
        const match = taperFrame(mode, frame);
        const filter: ExpressionSpecification = byOperator ? ['all', match, byOperator] : match;
        const id = routeLayerId('taper', mode, frame);
        for (const layer of [id, `${id}-casing`]) {
          if (map.getLayer(layer)) map.setFilter(layer, filter, NO_VALIDATE);
        }
      }
    }

    applyStationFilters();

    drawDisruptionFeatures();

    // Not refreshLegend() here: the layers have changed but nothing has been
    // drawn yet, so a query now returns the old frame. Drop the guard instead
    // and let the `idle` that follows the redraw do the counting.
    legendKey = '';
    cancelLegend();
    persist();
  }

  /**
   * The legend lists what is on screen, so it is recomputed whenever the view
   * settles. `idle` fires once per settled view rather than per frame, and the
   * signature guard drops the repeats that survive that (a resize, a hover).
   */
  let legendKey = '';

  /** Bumped to abandon a count in progress: the view moved, or a newer one began. */
  let legendRun = 0;

  async function refreshLegend() {
    if (!map.getLayer('route-count') || !map.isSourceLoaded('rail') || map.isMoving()) return;
    if (map.getZoom() >= 10 && !busRegistryLoaded) {
      void loadBusRegistry().then(() => {
        if (busRegistryLoaded) {
          legendKey = '';
          void refreshLegend();
        }
      });
    }

    const c = map.getCenter();
    const key =
      `${c.lng.toFixed(3)}/${c.lat.toFixed(3)}/${map.getZoom().toFixed(2)}/` +
      `${map.getCanvas().width}x${map.getCanvas().height}/` +
      `${[...state.modes].sort().join(',')}/${operatorKey(state.operators)}/${state.closures}`;
    if (key === legendKey) return;
    const run = ++legendRun;

    countClosures();

    // One read of the tiles for both counts: at a national zoom that is tens
    // of thousands of features, and reading them twice was most of the cost.
    // Count distinct lines, not features: one line is many tile segments.
    const lines = new Map<Mode, Set<string>>();
    const ids = new Set<string>();
    const everyone = new Map<Mode, Set<string>>();
    const ops = new Map<string, Set<string>>();
    const operatorInfo = new Map<string, { name: string; shown: boolean }>();
    for await (const batch of countableFeatures(run)) {
      for (const f of batch) {
        const mode = f.properties.mode as Mode;
        const id = String(f.properties.line);
        const rawOperator = String(f.properties.operator ?? '');
        // Operators are counted before the operator filter, so that one the
        // reader has switched off keeps its row and its honest count - the click
        // can then be undone. A line whose operator the data does not name has
        // nothing to list it under; it is drawn under whatever the filter allows.
        let operator = operatorInfo.get(rawOperator);
        if (!operator) {
          operator = {
            name: normalizeOperatorName(rawOperator),
            shown: operatorShown(state.operators, rawOperator),
          };
          operatorInfo.set(rawOperator, operator);
        }
        if (operator.name) {
          const set = ops.get(operator.name) ?? new Set<string>();
          set.add(id);
          ops.set(operator.name, set);
        }
        const every = everyone.get(mode) ?? new Set<string>();
        every.add(id);
        everyone.set(mode, every);
        if (!operator.shown) continue;
        const set = lines.get(mode) ?? new Set<string>();
        set.add(id);
        lines.set(mode, set);
        ids.add(id);
      }
    }
    // Abandoned part-way: the view moved on, and a newer count owns the panel.
    if (run !== legendRun) return;
    legendKey = key;
    // Everything filtered out by "only nothing" still lists its modes.
    const counted =
      !ids.size && state.operators.only && !state.operators.names.size ? everyone : lines;
    setVisibleModes(new Map([...counted].map(([mode, set]) => [mode, set.size])));
    setVisibleLines(ids);
    if (counted.get('coach')?.size) markCoachUsed();
    if (counted.get('bustrunk')?.size || counted.get('bus')?.size) markBusUsed();

    setVisibleOperators(new Map([...ops].map(([operator, set]) => [operator, set.size])));
  }

  /**
   * Routes in view that the modes allow, whatever the operator filter says -
   * read off `route-count`, which carries neither filter, and held to the
   * zoom each mode starts at the way its own layer is. The layer paints at
   * zero opacity; that hides it from the eye, not from a query.
   *
   * Read a cell of the screen at a time, yielding in between. A national view
   * is forty thousand features, which is a tenth of a second of unbroken work
   * in one query and a dropped frame or six for anyone who touches the page
   * meanwhile; in nine slices none of them is long enough to be felt. A line
   * that crosses cells is read more than once, which the callers' sets absorb.
   */
  async function* countableFeatures(run: number) {
    if (!map.getLayer('route-count')) return;
    const zoom = map.getZoom();
    const { clientWidth, clientHeight } = map.getCanvas();
    // Cells overlap by a pixel at the seams: a route lying exactly on one is
    // otherwise in neither. The outer edges are the canvas's own, so the cells
    // together cover what a single whole-screen query would.
    const w = clientWidth;
    const h = clientHeight;
    const grid = zoom < 11 ? 5 : 1;
    for (let row = 0; row < grid; row++) {
      for (let col = 0; col < grid; col++) {
        if (run !== legendRun || map.isMoving()) return;
        const box: [[number, number], [number, number]] = [
          [col === 0 ? 0 : (col * w) / grid - 1, row === 0 ? 0 : (row * h) / grid - 1],
          [
            col === grid - 1 ? w : ((col + 1) * w) / grid + 1,
            row === grid - 1 ? h : ((row + 1) * h) / grid + 1,
          ],
        ];
        const cell = grid === 1 ? undefined : box;
        const countLayers = ['route-count', 'bus-route-count'].filter((id) => map.getLayer(id));
        yield map.queryRenderedFeatures(cell, { layers: countLayers }).filter((f) => {
          const mode = f.properties.mode as Mode;
          return state.modes.has(mode) && zoom >= (MODE_SPECS[mode]?.minzoom ?? 0);
        });
        if (grid > 1) await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    }
  }

  /**
   * Closures in view, counted by id rather than by feature: one possession can
   * be several tile segments, and a section split across a tile boundary would
   * otherwise read as two.
   *
   * This is also where the construction credit is earned, because the overlay
   * arrives with the map rather than with a click, and where the day the
   * overlay describes is read off the first feature - it is the same for all of
   * them, being a property of the build.
   */
  // --- live disruptions ------------------------------------------------------

  let disruptionReading: DisruptionReading = { feed: null, failed: false };
  const disruptionPoll = watchDisruptions(
    () => state.disruptions,
    (reading) => {
      disruptionReading = reading;
      drawDisruptionFeatures();
      countDisruptions();
      if (reading.feed?.disruptions.length && !stationData.length && !searchData.length) {
        void loadStationSearch().then((search) => {
          if (search) drawDisruptionFeatures();
        });
      }
      const open = shownClosure?.startsWith(DISRUPTION_PANEL)
        ? shownClosure.slice(DISRUPTION_PANEL.length)
        : null;
      if (open) showDisruption(open, false);
    },
  );

  function drawDisruptionFeatures() {
    const source = map.getSource<GeoJSONSource>(DISRUPTION_SOURCE);
    if (!source) return;
    const all = disruptionReading.feed?.disruptions ?? [];
    const features = disruptionFeatures(
      all,
      stationData.length ? stationData : searchData,
      byId,
      (line) => state.modes.has(line.mode) && operatorShown(state.operators, line.operator),
    );
    source.setData(features);
    if (all.length) credit('disruptions');
  }

  function countDisruptions() {
    const bounds = map.getBounds().toArray().flat();
    const inView = (disruptionReading.feed?.disruptions ?? [])
      .filter((d) => disruptionInBounds(d, bounds))
      .sort((a, b) => a.section.localeCompare(b.section, 'de'));
    setDisruptions({ ...disruptionReading, inView });
  }

  function addDisruptionLayers() {
    map.addSource(DISRUPTION_SOURCE, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    // Under the stations, which are the map's anchors, as the closures are.
    const before = STATION_LAYERS.find((id) => map.getLayer(id));
    for (const layer of disruptionLayers(FONT_BOLD)) map.addLayer(layer, before);
    applyDisruptions();
    drawDisruptionFeatures();
    countDisruptions();
    map.on('moveend', countDisruptions);
  }

  function applyDisruptions() {
    for (const id of DISRUPTION_LAYER_IDS) {
      if (map.getLayer(id)) {
        setLayout(id, 'visibility', state.disruptions ? 'visible' : 'none');
      }
    }
    if (!state.disruptions && shownClosure?.startsWith(DISRUPTION_PANEL)) closeClosure();
    disruptionPoll.sync();
    persist();
  }

  /** `reveal` is false when a new reading only refreshes an open panel. */
  function showDisruption(id: string, reveal = true) {
    const record = disruptionReading.feed?.disruptions.find((d) => d.id === id);
    // One DB no longer reports stays as it was read until it is closed.
    if (!record) return;
    if (reveal) {
      resetTrace();
      hideHoverTip();
      returnStation = null;
      const hadSelection = state.selected !== null;
      state.selected = null;
      shownStation = null;
      shownClosure = DISRUPTION_PANEL + id;
      supersedeDepartures();
      if (hadSelection) applySelection();
    }
    const stationsForMatch = stationData.length ? stationData : searchData;
    const affectedLines = matchAffectedLines(record, stationsForMatch, byId);
    if (!stationsForMatch.length) {
      void loadStationSearch().then(() => {
        if (shownClosure === DISRUPTION_PANEL + id && searchData.length) {
          showDisruption(id, false);
        }
      });
    }
    renderDisruptionPanel(record, disruptionReading, closeClosure, {
      affectedLines,
      onSelectLine: (lineId) => {
        closeClosure();
        select(lineId);
      },
      onBypassVia: (via) => {
        closeClosure();
        planFromPlace(
          {
            name: via.name,
            lat: via.at[1],
            lon: via.at[0],
            stopId: null,
            area: '',
            kind: 'PLACE',
          },
          'to',
        );
      },
    });
    if (reveal) {
      revealSheet();
      persist();
    }
  }

  function countClosures() {
    const layers = CLOSURE_HIT_LAYER_IDS.filter((id) => map.getLayer(id));
    if (!layers.length || !state.closures) {
      setVisibleClosures([]);
      return;
    }

    const records = new Map<string, ClosureRecord>();
    for (const f of map.queryRenderedFeatures({ layers })) {
      const id = String(f.properties.id);
      if (!records.has(id))
        records.set(id, parseClosure(f.properties, f.geometry.type === 'Point', timetable));
    }
    setVisibleClosures(
      [...records.values()].sort((a, b) => a.section.localeCompare(b.section, 'de')),
    );
    if (records.size) markClosuresUsed();
  }

  /**
   * The legend is not what the reader is waiting for: it is recounted once the
   * view has been still for a moment, in idle time, and abandoned if the
   * reader moves on. Counting reads every feature in view, and doing that in
   * the frame right after each zoom step is a long task nobody asked for.
   */
  let legendTimer = 0;
  let legendIdle = 0;
  // Safari has no requestIdleCallback; a timeout stands in for it there.
  const whenIdle = (cb: () => void, timeout: number): number =>
    typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(cb, { timeout })
      : window.setTimeout(cb, 1);
  const cancelIdle = (handle: number) => {
    if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
  function cancelLegend() {
    legendRun++;
    window.clearTimeout(legendTimer);
    if (legendIdle) cancelIdle(legendIdle);
    legendTimer = legendIdle = 0;
  }
  let legendCounted = false;
  function scheduleLegend() {
    if (legendTimer || legendIdle) return;
    legendTimer = window.setTimeout(
      () => {
        legendTimer = 0;
        legendIdle = whenIdle(() => {
          legendIdle = 0;
          legendCounted = true;
          void refreshLegend();
        }, 1500);
      },
      legendCounted ? 250 : 0,
    );
  }
  map.on('idle', scheduleLegend);
  map.on('movestart', cancelLegend);

  function select(id: string | null, stationName?: string) {
    hideHoverTip();
    returnStation =
      id && stationName && shownStation
        ? { station: shownStation, services: stationServicePosition(id) }
        : null;
    state.selected = id;
    // One selection at a time: a line takes the column from a closure or a
    // station rather than stacking under it.
    resetTrace();
    shownClosure = null;
    shownStation = null;
    supersedeDepartures();
    applySelection(stationName);
    if (id) revealSheet();
    else restoreSheet();
    persist();
  }

  function closeLine() {
    map.stop();
    const previous = returnStation;
    if (previous) {
      openStation(previous.station, { centerMap: false });
      restoreStationServicePosition(previous.services);
      return;
    }

    const container = map.getContainer();
    const before = container.getBoundingClientRect();
    select(null);
    const after = container.getBoundingClientRect();
    // Keep the old map midpoint at the same screen position as the panel closes.
    const dx = after.left + after.width / 2 - (before.left + before.width / 2);
    const dy = after.top + after.height / 2 - (before.top + before.height / 2);
    if (dx || dy) map.resize().panBy([dx, dy], { duration: 0 });
  }

  const persist = () => writeState(state);

  // --- the planned journey on the map ---------------------------------------
  // Journey colours identify successive legs, not official network routes.

  const ITINERARY_SOURCE = 'itinerary';
  const ITINERARY_ALT_SOURCE = 'itinerary-alts';
  const NO_ITINERARY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
  let fullItineraryData = NO_ITINERARY;
  let visibleItineraryData = NO_ITINERARY;
  let shownItinerary: Itinerary | null = null;
  let shownAlternatives: AlternativeItinerary[] = [];

  let focusedJourneyPart: JourneyFocus = null;

  function itineraryData(it: Itinerary | null): GeoJSON.FeatureCollection {
    if (!it) return NO_ITINERARY;
    const features: GeoJSON.Feature[] = [];
    const view = journeyView(it);
    const paths = snappedLegPaths(view);
    const offsets = legOverlapOffsets(view.legs, paths);

    for (const { leg, index, number, colour, textColour } of view.legs) {
      const coords = paths[index];
      if (!coords || coords.length < 2) continue;
      const kind = leg.transit ? 'transit' : BIKE_MODES.has(leg.mode) ? 'bike' : 'walk';
      const overlapOffset = leg.transit ? (offsets.get(index) ?? 0) : 0;
      const label = leg.transit ? `${number} ${leg.line || leg.mode}` : '';
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: {
          kind,
          colour: kind === 'bike' ? BIKE_LEG_COLOUR : colour,
          textColour,
          leg: index,
          number,
          overlapOffset,
          label,
        },
      });
    }

    // Small boarding/alighting joints where access or egress meets a transit leg.
    for (let i = 0; i < view.legs.length - 1; i++) {
      const cur = view.legs[i];
      const next = view.legs[i + 1];
      if (cur.leg.transit === next.leg.transit) continue;
      const transitLeg = cur.leg.transit ? cur : next;
      const coords = paths[cur.index];
      const pt = coords?.[coords.length - 1];
      if (!pt) continue;
      // Avoid duplicating a numbered interchange marker.
      const onInterchange = view.interchanges.some(
        (c) =>
          c.arrivalIndex === cur.index ||
          c.departureIndex === next.index ||
          c.connectionIndices.includes(cur.index) ||
          c.connectionIndices.includes(next.index),
      );
      if (onInterchange) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: pt },
        properties: { kind: 'joint', colour: transitLeg.colour, leg: transitLeg.index },
      });
    }

    // One numbered interchange per transit-to-transit connection, including
    // zero-distance walks and adjacent transit legs. Access/egress is not a change.
    for (const change of view.interchanges) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: change.at },
        properties: { kind: 'change', number: change.number, label: changeMapLabel(change) },
      });
    }
    const first = it.legs[0];
    const last = it.legs[it.legs.length - 1];
    const primaryNames = new Set<string>();
    if (first?.from) {
      const label = resolvePlaceName(first.from.name, state.plan.from?.name);
      const at: [number, number] = [first.from.lon, first.from.lat];
      primaryNames.add(stationKey(label));
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: at },
        properties: { kind: 'origin', label },
      });
    }
    if (last?.to) {
      const label = resolvePlaceName(last.to.name, state.plan.to?.name);
      const at: [number, number] = [last.to.lon, last.to.lat];
      primaryNames.add(stationKey(label));
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: at },
        properties: { kind: 'dest', label },
      });
    }
    for (const change of view.interchanges) {
      primaryNames.add(stationKey(change.arrival.name));
      primaryNames.add(stationKey(change.departure.name));
    }
    // Promote intermediate transit stops along the route, deduplicated against
    // origin, destination, and interchange stations.
    const seenStops = new Set<string>();
    for (const { leg, index, colour } of view.legs) {
      if (!leg.transit) continue;
      for (const stop of leg.intermediateStops) {
        if (!Number.isFinite(stop.lon) || !Number.isFinite(stop.lat)) continue;
        const name = stop.name.trim();
        if (!name) continue;
        const key = stationKey(name);
        if (seenStops.has(key) || primaryNames.has(key)) continue;
        const at: [number, number] = [stop.lon, stop.lat];
        seenStops.add(key);
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: at },
          properties: {
            kind: 'stop',
            label: name,
            leg: index,
            colour,
            major: /\b(hbf|hauptbahnhof)\b/i.test(name) ? 1 : 0,
          },
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }

  function refreshJourneyStopSpacing() {
    const source = map.getSource<GeoJSONSource>(ITINERARY_SOURCE);
    if (!source) return;
    const anchors = [];
    const stops = [];
    for (const feature of fullItineraryData.features) {
      if (feature.geometry.type !== 'Point') continue;
      const point = map.project(feature.geometry.coordinates as [number, number]);
      if (feature.properties?.kind === 'stop') {
        stops.push({ feature, point, major: Number(feature.properties.major) });
      } else {
        anchors.push(point);
      }
    }
    stops.sort((a, b) => b.major - a.major);
    const kept = spacedJourneyStops(
      stops.map(({ point }) => point),
      anchors,
    );
    const hidden = new Set(
      stops.filter(({ point }) => !kept.has(point)).map(({ feature }) => feature),
    );
    const features = fullItineraryData.features.filter((feature) => !hidden.has(feature));
    const previous = visibleItineraryData.features;
    if (
      features.length === previous.length &&
      features.every((feature, i) => feature === previous[i])
    )
      return;
    visibleItineraryData = { type: 'FeatureCollection', features };
    source.setData(visibleItineraryData);
  }

  map.on('moveend', refreshJourneyStopSpacing);

  /** The change point's name, and under it the time and platforms where known. */
  function changeMapLabel(change: Interchange): string {
    const s = t();
    const minutes = changeMinutes(change);
    const { arrival, departure } = change;
    // The label has no room to say that a platform is only the usual one.
    const from = arrival.trackUsual ? null : arrival.track;
    const to = departure.trackUsual ? null : departure.track;
    const detail = [
      minutes === null
        ? ''
        : minutes < 0
          ? s.planMapChangeGone
          : shorterThanWalk(change)
            ? s.planMapChangeShort(minutes, walkMinutes(change))
            : s.planMapChangeTime(minutes),
      from && to ? s.planMapPlatforms(from, to) : '',
    ]
      .filter(Boolean)
      .join(', ');
    return detail ? `${change.label}\n${detail}` : change.label;
  }

  function alternativesData(alts: AlternativeItinerary[]): GeoJSON.FeatureCollection {
    if (!alts.length) return NO_ITINERARY;
    const features: GeoJSON.Feature[] = [];
    for (const { itinerary: it, index } of alts) {
      for (const coords of snappedLegPaths(journeyView(it))) {
        if (coords.length < 2) continue;
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords },
          properties: { kind: 'alt-line', altIndex: index },
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }

  // --- boxed alternative labels and row/route linking ------------------------

  const HOVER_SOURCE = 'itinerary-hover';
  let hoverShown: Itinerary | null = null;
  let altLabels: { marker: maplibregl.Marker; points: [number, number][] }[] = [];

  /** Draw the route of the journey being pointed at, over whatever is selected. */
  function showHoverRoute(it: Itinerary | null) {
    const next = it === shownItinerary || !shownItinerary ? null : it;
    if (next === hoverShown) return;
    hoverShown = next;
    map.getSource<GeoJSONSource>(HOVER_SOURCE)?.setData(
      next
        ? {
            type: 'FeatureCollection',
            features: snappedLegPaths(journeyView(next))
              .filter((coords) => coords.length > 1)
              .map((coords) => ({
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: coords },
                properties: {},
              })),
          }
        : NO_ITINERARY,
    );
  }

  /** Light the row and the route of one alternative, from the map's side. */
  function linkAlternative(index: number | null) {
    showHoverRoute(shownAlternatives.find((a) => a.index === index)?.itinerary ?? null);
    setPlannerLinked(index);
  }

  function drawAltLabels() {
    for (const { marker } of altLabels) marker.remove();
    altLabels = [];
    if (!shownItinerary) return;
    const s = t();
    const mainPaths = snappedLegPaths(journeyView(shownItinerary));
    const drawnCorridors: [number, number][][] = [...mainPaths];
    const mainDay = journeyDay(shownItinerary);
    const mainStartMs = shownItinerary.start.getTime();
    for (const { itinerary: it, index } of shownAlternatives) {
      if (it === shownItinerary) continue;
      const altPaths = snappedLegPaths(journeyView(it))
        .filter((coords) => coords.length > 1)
        .sort((a, b) => pathLength(b) - pathLength(a));
      if (!altPaths.length) continue;
      // Place at most one callout per genuinely distinct geographic corridor.
      let stretch: readonly [number, number][] | null = null;
      for (const path of altPaths) {
        const candidate = distinctCorridorStretch(path, drawnCorridors);
        if (candidate) {
          stretch = candidate;
          break;
        }
      }
      if (!stretch) continue;
      const mid = pathMidpoint(stretch);
      if (!mid) continue;
      drawnCorridors.push(...altPaths);
      const points = [
        mid,
        ...[0.3, 0.7, 0.15, 0.85].map((f) => stretch[Math.floor(stretch.length * f)]),
      ];
      const tz = it.legs[0]?.from.tz ?? null;
      const day = journeyDay(it);
      const what = s.planMapAlternative(
        it.direct ? null : Math.max(0, it.legs.filter((leg) => leg.transit).length - 1),
        formatDuration(it.seconds),
      );
      const when =
        it.direct || it.start.getTime() === mainStartMs
          ? ''
          : s.planMapLeaves(`${day === mainDay ? '' : `${day} `}${formatTime(it.start, tz)}`);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'map-alt-label';
      button.dataset.alt = String(index);
      for (const text of [what, when]) {
        if (!text) continue;
        const line = document.createElement('span');
        line.textContent = text;
        button.appendChild(line);
      }
      // The map would take a click or a held finger on the label for one on itself.
      // A drag that began on the label pans the map and chooses nothing.
      let pressed: { x: number; y: number } | null = null;
      button.addEventListener('pointerdown', (event) => {
        pressed = { x: event.clientX, y: event.clientY };
      });
      button.addEventListener('click', (event) => {
        // While a point is being picked, the map gets the click. A key press has
        // no point to give it.
        if (pickTarget && event.detail > 0) return;
        event.stopPropagation();
        const dragged =
          event.detail > 0 &&
          pressed &&
          Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5;
        if (dragged) return;
        selectPlannerItinerary(index, event.detail === 0);
      });
      button.addEventListener('contextmenu', (event) => event.stopPropagation());
      button.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse') linkAlternative(index);
      });
      button.addEventListener('pointerleave', () => linkAlternative(null));
      button.addEventListener('focus', () => linkAlternative(index));
      button.addEventListener('blur', () => linkAlternative(null));
      const marker = new maplibregl.Marker({ element: button }).setLngLat(mid).addTo(map);
      button.setAttribute('aria-label', s.planMapShow([what, when].filter(Boolean).join(', ')));
      altLabels.push({ marker, points });
    }
    layoutAltLabels();
  }

  function journeyDay(it: Itinerary): string {
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      timeZone: it.legs[0]?.from.tz ?? undefined,
    }).format(it.start);
  }

  /** Re-seat the labels for the current view, clear of each other and the controls. */
  function layoutAltLabels() {
    if (!altLabels.length) return;
    const visible = state.tab === 'plan';
    for (const { marker } of altLabels) marker.getElement().hidden = !visible;
    if (!visible) return;
    const container = map.getContainer();
    const view = container.getBoundingClientRect();
    const obstacles: Box[] = [];
    const route: Box[] = [];
    for (const node of document.querySelectorAll(
      '.map-tools > *, .maplibregl-ctrl-group, .map-credits, #sidebar, #detail.open',
    )) {
      const r = node.getBoundingClientRect();
      if (r.width && r.height)
        obstacles.push({
          left: r.left - view.left,
          top: r.top - view.top,
          right: r.right - view.left,
          bottom: r.bottom - view.top,
        });
    }
    // Start, finish and each change keep room for their mark and the name under
    // it, and no label lies across the selected route.
    for (const f of visibleItineraryData.features) {
      if (f.geometry.type === 'Point' && f.properties?.kind !== 'joint') {
        const { x, y } = map.project(f.geometry.coordinates as [number, number]);
        obstacles.push({ left: x - 70, top: y - 14, right: x + 70, bottom: y + 46 });
      }
      if (f.geometry.type !== 'LineString') continue;
      const screen = f.geometry.coordinates.map((c) => map.project(c as [number, number]));
      for (let i = 1; i < screen.length; i++) {
        const a = screen[i - 1];
        const b = screen[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
        for (let step = 0; step < steps; step++) {
          const x = a.x + ((b.x - a.x) * step) / steps;
          const y = a.y + ((b.y - a.y) * step) / steps;
          if (x < 0 || y < 0 || x > view.width || y > view.height) continue;
          // One box per few pixels of route, however densely it is surveyed.
          const last = route[route.length - 1];
          if (last && Math.hypot(x - (last.left + 3), y - (last.top + 3)) < 5) continue;
          route.push({ left: x - 3, top: y - 3, right: x + 3, bottom: y + 3 });
        }
      }
    }
    const spots = placeLabels(
      altLabels.map(({ marker, points }) => ({
        points: points.map((point) => map.project(point)),
        width: marker.getElement().offsetWidth,
        height: marker.getElement().offsetHeight,
      })),
      { width: view.width, height: view.height },
      obstacles,
      route,
    );
    spots.forEach((spot, i) => {
      const { marker, points } = altLabels[i];
      marker.getElement().classList.toggle('no-room', !spot);
      if (spot) marker.setLngLat(points[spot.point]).setOffset(spot.offset);
    });
  }
  map.on('moveend', layoutAltLabels);
  map.on('resize', layoutAltLabels);

  const itineraryWidth = (scale: number): ExpressionSpecification => [
    'interpolate',
    ['linear'],
    ['zoom'],
    5,
    2.5 * scale,
    11,
    5 * scale,
    15,
    8 * scale,
  ];

  const itineraryOffset: ExpressionSpecification = [
    'interpolate',
    ['linear'],
    ['zoom'],
    5,
    ['*', ['coalesce', ['get', 'overlapOffset'], 0], 2.8],
    11,
    ['*', ['coalesce', ['get', 'overlapOffset'], 0], 5.6],
    15,
    ['*', ['coalesce', ['get', 'overlapOffset'], 0], 8.8],
  ];

  const ITINERARY_HIT_LAYERS = [
    'itinerary-changes',
    'itinerary-change-numbers',
    'itinerary-leg-badges',
    'itinerary-transit',
    'itinerary-bike',
    'itinerary-walk',
    'itinerary-alt-line',
  ];

  /**
   * Added after the style rather than inside it: the itinerary is a runtime
   * GeoJSON source with no place in a static style. Idempotent, so it can be
   * called again on any event that might have replaced the style's layers.
   */
  function ensureItineraryLayers() {
    if (!map.getSource(ITINERARY_ALT_SOURCE)) {
      map.addSource(ITINERARY_ALT_SOURCE, {
        type: 'geojson',
        data: alternativesData(shownAlternatives),
      });
    }
    if (!map.getSource(ITINERARY_SOURCE)) {
      map.addSource(ITINERARY_SOURCE, {
        type: 'geojson',
        data: visibleItineraryData,
      });
    }
    if (map.getLayer('itinerary-casing')) return;

    const kind = (value: string): ExpressionSpecification => ['==', ['get', 'kind'], value];
    const colour: ExpressionSpecification = ['get', 'colour'];
    const line = (
      id: string,
      source: string,
      colour: string | ExpressionSpecification,
      width: number,
      paint: LineLayerSpecification['paint'] = {},
      filter?: ExpressionSpecification,
      cap: 'round' | 'butt' = 'round',
    ) =>
      map.addLayer({
        id,
        source,
        type: 'line',
        ...(filter ? { filter } : {}),
        layout: { 'line-cap': cap, 'line-join': 'round' },
        paint: { 'line-color': colour, 'line-width': itineraryWidth(width), ...paint },
      });

    line(
      'itinerary-alt-casing',
      ITINERARY_ALT_SOURCE,
      LNVG.white,
      1.65,
      { 'line-opacity': 0.78 },
      kind('alt-line'),
    );
    line(
      'itinerary-alt-line',
      ITINERARY_ALT_SOURCE,
      '#6b6b6b',
      0.85,
      { 'line-opacity': 0.45 },
      kind('alt-line'),
    );
    line(
      'itinerary-casing',
      ITINERARY_SOURCE,
      LNVG.white,
      2.05,
      {
        'line-offset': itineraryOffset,
        'line-opacity': 0.98,
      },
      ['==', ['geometry-type'], 'LineString'],
    );
    line(
      'itinerary-walk',
      ITINERARY_SOURCE,
      '#1a1a1a',
      0.72,
      { 'line-dasharray': [0.35, 1.45] },
      kind('walk'),
    );
    line(
      'itinerary-bike',
      ITINERARY_SOURCE,
      BIKE_LEG_COLOUR,
      0.84,
      { 'line-dasharray': [2.2, 1.2] },
      kind('bike'),
      'butt',
    );
    line(
      'itinerary-transit',
      ITINERARY_SOURCE,
      colour,
      1,
      { 'line-offset': itineraryOffset },
      kind('transit'),
    );

    // Hover has a separate source so pointing never re-parses the active itinerary.
    map.addSource(HOVER_SOURCE, { type: 'geojson', data: NO_ITINERARY });
    line('itinerary-hover-casing', HOVER_SOURCE, LNVG.white, 1.9);
    line('itinerary-hover', HOVER_SOURCE, '#1a1a1a', 0.9);

    const mark = (
      id: string,
      featureKind: string,
      radii: number[],
      fill: string,
      stroke?: [string | ExpressionSpecification, number],
    ) =>
      map.addLayer({
        id: `itinerary-${id}`,
        type: 'circle',
        source: ITINERARY_SOURCE,
        filter: kind(featureKind),
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            ...radii,
          ] as ExpressionSpecification,
          'circle-color': fill,
          ...(stroke ? { 'circle-stroke-color': stroke[0], 'circle-stroke-width': stroke[1] } : {}),
        },
      });
    mark('joints', 'joint', [5, 3, 11, 4.5, 15, 6], LNVG.white, [colour, 2]);
    mark('changes', 'change', [5, 7.5, 11, 9.5, 15, 11], LNVG.white, ['#1a1a1a', 2.2]);
    mark('origin-ring', 'origin', [5, 5.5, 11, 7, 15, 8.5], LNVG.white, ['#1a1a1a', 2.4]);
    mark('origin-dot', 'origin', [5, 2, 11, 2.8, 15, 3.4], LNVG.darkBlue);
    mark('dest', 'dest', [5, 5.5, 11, 7, 15, 8.5], '#1a1a1a', [LNVG.white, 2.2]);
    map.addLayer({
      id: 'itinerary-change-numbers',
      type: 'symbol',
      source: ITINERARY_SOURCE,
      filter: ['==', ['get', 'kind'], 'change'],
      layout: {
        'text-field': ['to-string', ['get', 'number']],
        'text-font': FONT_BOLD,
        'text-size': 11.5,
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': '#1a1a1a' },
    });
    // Inline transit leg shields (e.g. "1 S 3", "2 ICE 572") along each leg.
    map.addLayer({
      id: 'itinerary-leg-badges',
      type: 'symbol',
      source: ITINERARY_SOURCE,
      filter: ['all', ['==', ['get', 'kind'], 'transit'], ['!=', ['get', 'label'], '']],
      layout: {
        'symbol-placement': 'line-center',
        'text-field': ['get', 'label'],
        'text-font': FONT_BOLD,
        'text-size': 11,
        'text-padding': 10,
        'text-allow-overlap': false,
        'text-rotation-alignment': 'viewport',
        'text-pitch-alignment': 'viewport',
      },
      paint: {
        'text-color': ['coalesce', ['get', 'textColour'], '#ffffff'],
        'text-halo-color': ['get', 'colour'] as ExpressionSpecification,
        'text-halo-width': 2.6,
      },
    });
    mark('stops', 'stop', [5, 2.2, 8, 3, 11, 3.8, 15, 4.8], LNVG.white, [colour, 1.6]);
    map.addLayer({
      id: 'itinerary-stop-labels',
      type: 'symbol',
      source: ITINERARY_SOURCE,
      filter: ['==', ['get', 'kind'], 'stop'],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': FONT_MEDIUM,
        'text-size': ['interpolate', ['linear'], ['zoom'], 6, 10.5, 11, 11.5],
        'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
        'text-radial-offset': 0.75,
        'text-justify': 'auto',
        'text-max-width': 14,
        'text-padding': 8,
        'text-allow-overlap': false,
        'text-optional': true,
        'symbol-sort-key': ['case', ['==', ['get', 'major'], 1], 0, 1],
      },
      paint: {
        'text-color': '#333333',
        'text-halo-color': LNVG.white,
        'text-halo-width': 1.8,
      },
    });
    map.addLayer({
      id: 'itinerary-labels',
      type: 'symbol',
      source: ITINERARY_SOURCE,
      filter: ['in', ['get', 'kind'], ['literal', ['change', 'origin', 'dest']]],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': FONT_BOLD,
        'text-size': 12.5,
        'text-variable-anchor': [
          'top',
          'bottom',
          'left',
          'right',
          'top-left',
          'top-right',
          'bottom-left',
          'bottom-right',
        ],
        'text-radial-offset': 1.15,
        'text-justify': 'auto',
        'text-max-width': 16,
        'text-padding': 4,
        'text-allow-overlap': false,
      },
      paint: {
        'text-color': '#1a1a1a',
        'text-halo-color': LNVG.white,
        'text-halo-width': 2,
      },
    });
  }

  function drawItinerary(it: Itinerary | null, alternatives: AlternativeItinerary[] = []) {
    if (it && (shownStation || shownClosure || state.selected)) select(null);
    shownItinerary = it;
    shownAlternatives = it ? alternatives : [];
    focusedJourneyPart = null;
    ensureItineraryLayers();
    showHoverRoute(null);
    fullItineraryData = itineraryData(it);
    refreshJourneyStopSpacing();
    map
      .getSource<GeoJSONSource>(ITINERARY_ALT_SOURCE)
      ?.setData(alternativesData(shownAlternatives));
    applyJourneyFocus();
    applySelection();
    drawAltLabels();
    if (it) fitItinerary(it);
  }

  /**
   * The same journey with other times: its change labels follow, but the view,
   * the focused part and anything opened over it stay as the reader left them.
   */
  function relabelItinerary(it: Itinerary) {
    if (!shownItinerary) return;
    shownItinerary = it;
    const draw = () => {
      if (shownItinerary !== it) return;
      fullItineraryData = itineraryData(it);
      refreshJourneyStopSpacing();
      applyPlanMapHierarchy();
    };
    // A phone takes the map's context from a page in the background. Until it
    // gives it back there is no style to draw into, and MapLibre throws.
    if (map.style) draw();
    else void map.once('style.load', draw);
  }

  /** Bring the whole journey into view, the way picking a route out of a list should. */
  function fitItinerary(it: Itinerary) {
    fitJourneyPoints(
      it.legs.flatMap((leg) => [
        [leg.from.lon, leg.from.lat] as [number, number],
        ...leg.path,
        [leg.to.lon, leg.to.lat] as [number, number],
      ]),
      13,
    );
  }

  function fitJourneyPoints(points: [number, number][], maxZoom: number) {
    if (!points.length) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const point of points) bounds.extend(point);
    // Leave room for above-route labels and the visible right-side control rail.
    const mapRect = map.getContainer().getBoundingClientRect();
    let controlInset = 0;
    for (const control of map
      .getContainer()
      .querySelectorAll<HTMLElement>(
        '.maplibregl-ctrl-top-right .maplibregl-ctrl-group, .maplibregl-ctrl-bottom-right .maplibregl-ctrl-group',
      )) {
      const rect = control.getBoundingClientRect();
      if (rect.width && rect.width < mapRect.width / 3 && mapRect.height > 332)
        controlInset = Math.max(controlInset, mapRect.right - rect.left);
    }
    const pad = Math.min(64, mapRect.height / 5, mapRect.width / 5);
    // Only the visible card that overlaps the canvas consumes camera space.
    const leftInset = Math.max(
      0,
      ...Array.from(
        document.querySelectorAll<HTMLElement>(
          'body.tab-plan #sidebar, body.tab-plan #detail.open',
        ),
      )
        .filter((panel) => panel.getClientRects().length)
        .map((panel) => panel.getBoundingClientRect())
        .filter((rect) => rect.top < mapRect.bottom && rect.left < mapRect.right)
        .map((rect) => rect.right - mapRect.left),
    );
    const back = document.querySelector<HTMLElement>('.plan-back')?.getBoundingClientRect();
    const topInset = back?.height ? Math.max(0, back.bottom - mapRect.top) : 0;
    map.fitBounds(bounds, {
      padding: {
        top: Math.min(mapRect.height / 2, Math.max(pad, topInset + 8)),
        bottom: Math.min(48, pad),
        left: leftInset + pad,
        right: Math.max(
          pad + controlInset,
          window.matchMedia('(max-width: 820px)').matches ? 64 : 48,
        ),
      },
      maxZoom,
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600,
    });
  }

  function applyJourneyFocus() {
    const view = shownItinerary ? journeyView(shownItinerary) : null;
    const change =
      focusedJourneyPart?.kind === 'change'
        ? view?.interchanges.find((c) => c.number === focusedJourneyPart?.index)
        : null;
    const indices =
      focusedJourneyPart?.kind === 'leg'
        ? [focusedJourneyPart.index]
        : change
          ? change.connectionIndices.filter(
              (index) => (view?.legs[index]?.leg.path.length ?? 0) >= 2,
            )
          : [];
    // A same-station transfer can have no street geometry; keep its two trains
    // visible while emphasizing the numbered marker instead.
    if (change && !indices.length) indices.push(change.arrivalIndex, change.departureIndex);
    const opacity: number | ExpressionSpecification = focusedJourneyPart
      ? ['case', ['in', ['get', 'leg'], ['literal', indices]], 1, 0.25]
      : 1;
    for (const layer of ['itinerary-transit', 'itinerary-walk', 'itinerary-bike']) {
      if (map.getLayer(layer)) setPaint(layer, 'line-opacity', opacity);
    }
    if (map.getLayer('itinerary-casing'))
      setPaint(
        'itinerary-casing',
        'line-opacity',
        focusedJourneyPart ? ['*', opacity, 0.98] : 0.98,
      );
    for (const layer of ['itinerary-joints', 'itinerary-stops']) {
      if (map.getLayer(layer)) {
        setPaint(layer, 'circle-opacity', opacity);
        setPaint(layer, 'circle-stroke-opacity', opacity);
      }
    }
    if (map.getLayer('itinerary-stop-labels')) {
      setPaint('itinerary-stop-labels', 'text-opacity', opacity);
    }
    for (const [layer, prop, normal] of [
      ['itinerary-alt-casing', 'line-opacity', 0.78],
      ['itinerary-alt-line', 'line-opacity', 0.45],
    ] as const) {
      if (map.getLayer(layer)) setPaint(layer, prop, focusedJourneyPart ? normal * 0.25 : normal);
    }
    for (const { marker } of altLabels)
      // MapLibre owns the element's inline opacity, so it has to be asked.
      marker.setOpacity(focusedJourneyPart ? '0.45' : '1');
    if (map.getLayer('itinerary-leg-badges')) {
      setPaint('itinerary-leg-badges', 'text-opacity', opacity);
    }
    if (map.getLayer('itinerary-changes')) {
      setPaint(
        'itinerary-changes',
        'circle-stroke-width',
        change ? ['case', ['==', ['get', 'number'], change.number], 4, 2.2] : 2.2,
      );
    }
  }

  async function focusJourneyPart(focus: JourneyFocus) {
    focusedJourneyPart = focus;
    applyJourneyFocus();
    if (shownItinerary && focus?.kind === 'change') {
      const change = journeyView(shownItinerary).interchanges.find((c) => c.number === focus.index);
      if (change) {
        if (isPhoneSheetTall()) {
          resetSheetHeight();
          setChrome('full');
          await Promise.allSettled(
            document
              .getElementById('app')!
              .getAnimations()
              .map((animation) => animation.finished),
          );
          if (focusedJourneyPart !== focus) return;
          map.resize();
        }
        fitJourneyPoints(change.path, 17);
      }
    }
  }

  // --- interactions ---------------------------------------------------------

  const routeLayers = [
    ...MODES.map((m) => `route-${m}`),
    ...MODES.map((m) => `route-${m}${LD_EXPANDED_SUFFIX}`),
    ...MODES.map((m) => `taper-${m}`),
    ...MODES.map((m) => `taper-${m}${LD_EXPANDED_SUFFIX}`),
  ];
  const routeStrokeLayers = new Set(routeLayers);
  const routeBadgeLayers = ['route-badges', 'bus-route-badges', 'ld-count-badges'];
  const STATION_LAYERS = [...STOP_MARK_LAYERS, 'station-positions'];

  function routeRecords(hits: readonly maplibregl.MapGeoJSONFeature[], includeBadges = false) {
    const lines = new Map<string, LineRecord>();
    for (const { layer, properties } of hits) {
      if (
        !routeStrokeLayers.has(layer.id) &&
        !(includeBadges && routeBadgeLayers.includes(layer.id))
      ) {
        continue;
      }
      const line = byId.get(String(properties.line));
      if (line) lines.set(line.id, line);
    }
    return [...lines.values()];
  }

  function sharedStreetLines(hits: readonly maplibregl.MapGeoJSONFeature[]) {
    const lines = routeRecords(hits);
    return lines.length > 1 && lines.some((line) => isBusMode(line.mode))
      ? lines.sort(compareLines)
      : [];
  }

  map.on('moveend', () => {
    if (planFocusActive()) applyPlanMapHierarchy();
  });
  map.on('sourcedata', (event) => {
    if (event.sourceId === 'places' && event.isSourceLoaded && planFocusActive()) {
      applyPlanMapHierarchy();
    }
  });
  installRailTapers(
    map,
    () => ({
      modes: state.modes,
      operators: state.operators,
      selected: state.selected,
      quiet: quietFactor(),
    }),
    coarsePointer,
  );

  // Floating hover tooltip & multi-line bundle disambiguation picker, attached
  // to the map container so they stay positioned over the canvas.
  const hoverTip = document.createElement('div');
  hoverTip.className = 'map-hover-tip';
  hoverTip.hidden = true;
  hoverTip.setAttribute('aria-hidden', 'true');
  map.getContainer().appendChild(hoverTip);

  const bundlePicker = document.createElement('div');
  bundlePicker.className = 'bundle-picker';
  bundlePicker.hidden = true;
  bundlePicker.setAttribute('role', 'dialog');
  let bundleOpener: HTMLElement | null = null;
  const mapContainer = map.getContainer();
  const app = document.getElementById('app')!;
  mapContainer.appendChild(bundlePicker);

  function hideHoverTip() {
    hoverTip.hidden = true;
    setHoveredLine(null);
  }

  function closeBundlePicker() {
    if (bundlePicker.hidden) return;
    bundlePicker.hidden = true;
    bundlePicker.innerHTML = '';
    bundlePicker.classList.remove('in-sheet');
    bundlePicker.style.removeProperty('left');
    bundlePicker.style.removeProperty('top');
    if (bundlePicker.parentElement !== mapContainer) mapContainer.appendChild(bundlePicker);
    setHoveredLine(null);
    (bundleOpener?.isConnected ? bundleOpener : map.getCanvas()).focus();
    bundleOpener = null;
  }

  let tipKey: string | null = null;

  function positionHoverTip(point: { x: number; y: number }) {
    hoverTip.hidden = false;
    const box = map.getContainer().getBoundingClientRect();
    const tipW = hoverTip.offsetWidth || 160;
    const tipH = hoverTip.offsetHeight || 28;
    const left = Math.max(10, Math.min(box.width - tipW - 10, point.x + 12));
    const above = point.y - tipH - 12;
    const top = above >= 10 ? above : Math.max(10, Math.min(point.y + 12, box.height - tipH - 10));
    hoverTip.style.left = `${left}px`;
    hoverTip.style.top = `${top}px`;
  }

  function showTip(key: string, html: string, point: { x: number; y: number }, grouped = false) {
    // The tip follows every pointer move but its content only changes with what it describes.
    if (key !== tipKey) {
      tipKey = key;
      hoverTip.classList.toggle('map-hover-tip-group', grouped);
      hoverTip.innerHTML = html;
    }
    positionHoverTip(point);
  }

  function lineTipBadge(line: LineRecord) {
    return `<span class="badge" style="background:${line.colour};color:${textOn(line.colour)}">${esc(line.ref || line.name)}</span>`;
  }

  function showLineHoverTip(line: LineRecord, point: { x: number; y: number }) {
    showTip(
      `line:${line.id}`,
      lineTipBadge(line) +
        (line.name && line.name !== line.ref
          ? `<span class="map-hover-tip-name">${esc(line.name)}</span>`
          : ''),
      point,
    );
  }

  function showStreetHoverTip(lines: LineRecord[], point: { x: number; y: number }) {
    setHoveredLine(null);
    showTip(
      JSON.stringify(['street', ...lines.map((line) => line.id)]),
      `<div class="map-hover-tip-lines">${lines.map(lineTipBadge).join('')}</div><span class="map-hover-tip-hint">${esc(t().clickToChooseLine)}</span>`,
      point,
      true,
    );
  }

  function showStopHoverTip(name: string, point: { x: number; y: number }) {
    // A stop wins over the routes under it, so clear any line hover it replaces.
    setHoveredLine(null);
    showTip(`stop:${name}`, `<span class="map-hover-tip-stop">${esc(name)}</span>`, point);
  }

  function openBundlePicker(lines: LineRecord[], point: { x: number; y: number }) {
    hideHoverTip();
    bundleOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    bundlePicker.innerHTML = '';
    bundlePicker.setAttribute('aria-label', t().linesHere(lines.length));
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bundle-picker-close';
    closeBtn.setAttribute('aria-label', t().close);
    closeBtn.appendChild(icon('x'));
    closeBtn.onclick = () => closeBundlePicker();

    const list = document.createElement('div');
    list.className = 'bundle-picker-list';
    for (const [index, line] of lines.entries()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'bundle-picker-row';
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.style.background = line.colour;
      badge.style.color = textOn(line.colour);
      badge.textContent = line.ref || line.name;
      const name = document.createElement('span');
      name.className = 'bundle-picker-name';
      name.textContent = line.name !== line.ref ? line.name : t()[line.mode];
      row.append(badge, name);
      row.onmouseenter = () => setHoveredLine(line.id);
      row.onfocus = () => setHoveredLine(line.id);
      row.onmouseleave = () => setHoveredLine(null);
      row.onclick = () => {
        closeBundlePicker();
        select(line.id);
      };
      if (index === 0) {
        const firstRow = document.createElement('div');
        firstRow.className = 'bundle-picker-first-row';
        firstRow.append(row, closeBtn);
        list.appendChild(firstRow);
      } else {
        list.appendChild(row);
      }
    }

    bundlePicker.appendChild(list);
    bundlePicker.hidden = false;
    const box = mapContainer.getBoundingClientRect();
    const rows = Array.from(list.children).slice(0, 2) as HTMLElement[];
    const neededListHeight = 10 + rows.reduce((height, row) => height + row.offsetHeight, 0);
    if (isPhoneSheetTall() && list.clientHeight < neededListHeight) {
      bundlePicker.classList.add('in-sheet');
      app.appendChild(bundlePicker);
    } else {
      const w = bundlePicker.offsetWidth || 224;
      const h = bundlePicker.offsetHeight || 180;
      const left = Math.max(10, Math.min(point.x + 12, box.width - w - 56));
      const top = Math.max(10, Math.min(point.y - 16, box.height - h - 44));
      bundlePicker.style.left = `${left}px`;
      bundlePicker.style.top = `${top}px`;
    }
    (list.querySelector<HTMLButtonElement>('button') ?? closeBtn).focus();
  }

  /** Generous hit-test bounding box around a pointer/touch point. */
  function hitBox(
    point: { x: number; y: number },
    coarse = false,
  ): [[number, number], [number, number]] {
    const r = coarse ? 12 : 7;
    return [
      [point.x - r, point.y - r],
      [point.x + r, point.y + r],
    ];
  }

  // A slow departures response must never paint into a board that has moved
  // on: `liveToken` identifies the request that is currently allowed to
  // write, and is bumped whenever the inspector moves off the station, which
  // also aborts whatever was still in flight.
  let liveController: AbortController | null = null;
  let liveRefresh: number | undefined;
  let liveToken = 0;

  /** Anything that takes the inspector away from a station ends its board. */
  function supersedeDepartures() {
    liveController?.abort();
    liveController = null;
    window.clearTimeout(liveRefresh);
    liveToken++;
  }

  /**
   * Explicit layer whitelist for hit-testing (keeps clicks isolated from any
   * underlying raster or vector basemap layers).
   */
  const activeItineraryLayers = () =>
    shownItinerary && state.tab === 'plan'
      ? ITINERARY_HIT_LAYERS.filter((id) => map.getLayer(id))
      : [];

  const clickable = () => [
    ...activeItineraryLayers(),
    ...STATION_LAYERS.filter((id) => map.getLayer(id)),
    ...DISRUPTION_HIT_LAYER_IDS.filter((id) => map.getLayer(id)),
    ...CLOSURE_HIT_LAYER_IDS.filter((id) => map.getLayer(id)),
    ...routeLayers.filter((id) => map.getLayer(id)),
    ...routeBadgeLayers.filter((id) => map.getLayer(id)),
  ];

  // --- map point pin (right-click, touch long-press, search place) & pick-on-map ---
  const mapWrap = map.getContainer();
  let mapPinMarker: maplibregl.Marker | null = null;
  let mapPinCard: HTMLElement | null = null;
  let mapPinAbort: AbortController | null = null;
  let mapPickBanner: HTMLElement | null = null;
  let pickTarget: 'from' | 'to' | null = null;
  let pickPreviousChrome: ChromeMode | null = null;
  let pickAbort: AbortController | null = null;
  let suppressClickUntil = 0;
  let suppressContextMenuUntil = 0;

  function formatCoordLabel(lon: number, lat: number): string {
    return `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
  }

  function closeMapPoint() {
    mapPinAbort?.abort();
    mapPinAbort = null;
    mapPinMarker?.remove();
    mapPinMarker = null;
    mapPinCard?.remove();
    mapPinCard = null;
  }

  function cancelPickOnMap(restoreSheetMode = true) {
    if (!pickTarget && !pickAbort) return;
    pickTarget = null;
    pickAbort?.abort();
    pickAbort = null;
    map.getContainer().classList.remove('is-picking');
    mapPickBanner?.remove();
    mapPickBanner = null;
    if (restoreSheetMode && pickPreviousChrome && state.chrome === 'peek') {
      setChrome(pickPreviousChrome);
    }
    pickPreviousChrome = null;
  }

  function startPickOnMap(which: 'from' | 'to') {
    closeMapPoint();
    cancelPickOnMap(false);
    pickTarget = which;
    map.getContainer().classList.add('is-picking');
    if (window.matchMedia('(max-width: 820px)').matches && state.chrome !== 'peek') {
      pickPreviousChrome = state.chrome;
      setChrome('peek');
    } else {
      pickPreviousChrome = null;
    }
    const s = t();
    const banner = document.createElement('div');
    banner.className = 'map-pick-banner';
    banner.setAttribute('role', 'status');
    const prompt = document.createElement('span');
    prompt.textContent = s.planPickMapPrompt(which);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'map-pick-cancel';
    cancel.textContent = s.planCancel;
    cancel.onclick = () => cancelPickOnMap(true);
    banner.append(prompt, cancel);
    banner.addEventListener('click', (e) => e.stopPropagation());
    mapWrap.appendChild(banner);
    mapPickBanner = banner;
  }

  function openMapPoint(lon: number, lat: number, knownPlace?: Place) {
    cancelPickOnMap(false);
    closeMapPoint();
    closeBundlePicker();
    const s = t();
    let currentPlace: Place = knownPlace ?? placeFromLonLat(lon, lat, formatCoordLabel(lon, lat));

    const dot = document.createElement('div');
    dot.className = 'map-pin-dot';
    mapPinMarker = new maplibregl.Marker({ element: dot, draggable: true })
      .setLngLat([lon, lat])
      .addTo(map);

    const card = document.createElement('div');
    card.className = 'map-pin-card';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', s.planMapPoint);

    const head = document.createElement('div');
    head.className = 'map-pin-head';
    const title = document.createElement('strong');
    title.className = 'map-pin-title';
    title.textContent = knownPlace ? knownPlace.name : s.loading;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'map-pin-close';
    closeBtn.setAttribute('aria-label', s.close);
    closeBtn.appendChild(icon('x', 16));
    closeBtn.onclick = closeMapPoint;
    head.append(title, closeBtn);

    const hint = document.createElement('p');
    hint.className = 'muted map-pin-hint';
    hint.textContent = knownPlace?.area ? knownPlace.area : s.planMapPointHint;

    const actions = document.createElement('div');
    actions.className = 'map-pin-actions';
    const fromBtn = document.createElement('button');
    fromBtn.type = 'button';
    fromBtn.className = 'map-pin-btn map-pin-primary';
    fromBtn.textContent = s.planDirectionsFrom;
    fromBtn.onclick = () => {
      const p = currentPlace;
      closeMapPoint();
      planFromPlace(p, 'from');
    };
    const toBtn = document.createElement('button');
    toBtn.type = 'button';
    toBtn.className = 'map-pin-btn map-pin-secondary';
    toBtn.textContent = s.planDirectionsTo;
    toBtn.onclick = () => {
      const p = currentPlace;
      closeMapPoint();
      planFromPlace(p, 'to');
    };
    actions.append(fromBtn, toBtn);

    card.append(head, hint, actions);
    card.addEventListener('click', (e) => e.stopPropagation());
    card.addEventListener('contextmenu', (e) => e.stopPropagation());
    mapWrap.appendChild(card);
    mapPinCard = card;

    const resolveAt = (lng: number, lt: number) => {
      mapPinAbort?.abort();
      const ac = new AbortController();
      mapPinAbort = ac;
      title.textContent = s.loading;
      currentPlace = placeFromLonLat(lng, lt, formatCoordLabel(lng, lt));
      reverseGeocode(lng, lt, ac.signal)
        .then((place) => {
          if (ac.signal.aborted) return;
          if (place) {
            currentPlace = { ...place, lat: lt, lon: lng };
            title.textContent = place.name;
            hint.textContent = place.area || s.planMapPointHint;
          } else {
            title.textContent = formatCoordLabel(lng, lt);
            hint.textContent = s.planMapPointHint;
          }
        })
        .catch(() => {
          if (ac.signal.aborted) return;
          title.textContent = formatCoordLabel(lng, lt);
          hint.textContent = s.planMapPointHint;
        });
    };

    if (!knownPlace) resolveAt(lon, lat);

    mapPinMarker.on('dragend', () => {
      const pos = mapPinMarker?.getLngLat();
      if (pos) resolveAt(pos.lng, pos.lat);
    });
  }

  map.on('contextmenu', (e) => {
    e.preventDefault();
    if (Date.now() < suppressContextMenuUntil) return;
    openMapPoint(e.lngLat.lng, e.lngLat.lat);
  });

  // Single-finger touch long-press (500ms) for From here / To here.
  // Cancels immediately on multi-touch (pinch), >10px movement (pan), or release (tap).
  const canvasWrap = map.getCanvasContainer();
  let longPressTimer: number | undefined;
  let longPressStart: { x: number; y: number } | null = null;
  let longPressFired = false;
  const cancelLongPress = () => {
    window.clearTimeout(longPressTimer);
    longPressTimer = undefined;
    longPressStart = null;
  };
  canvasWrap.addEventListener(
    'touchstart',
    (e: TouchEvent) => {
      if (e.target !== map.getCanvas()) return;
      if (e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      longPressFired = false;
      const touch = e.touches[0];
      longPressStart = { x: touch.clientX, y: touch.clientY };
      longPressTimer = window.setTimeout(() => {
        if (!longPressStart) return;
        const rect = canvasWrap.getBoundingClientRect();
        const lngLat = map.unproject([longPressStart.x - rect.left, longPressStart.y - rect.top]);
        cancelLongPress();
        longPressFired = true;
        suppressContextMenuUntil = Date.now() + 800;
        openMapPoint(lngLat.lng, lngLat.lat);
      }, 500);
    },
    { passive: true },
  );
  canvasWrap.addEventListener(
    'touchmove',
    (e: TouchEvent) => {
      if (!longPressStart) return;
      if (e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      const touch = e.touches[0];
      if (Math.hypot(touch.clientX - longPressStart.x, touch.clientY - longPressStart.y) > 10) {
        cancelLongPress();
      }
    },
    { passive: true },
  );
  const finishLongPress = () => {
    cancelLongPress();
    if (longPressFired) {
      suppressClickUntil = Date.now() + 450;
      longPressFired = false;
    }
  };
  canvasWrap.addEventListener('touchend', finishLongPress, { passive: true });
  canvasWrap.addEventListener('touchcancel', finishLongPress, { passive: true });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (pickTarget || pickAbort) {
        e.preventDefault();
        cancelPickOnMap(true);
      } else if (mapPinCard) {
        e.preventDefault();
        closeMapPoint();
      }
    }
  });

  map.on('click', (e) => {
    cancelHover();
    if (Date.now() < suppressClickUntil) return;
    if (pickTarget) {
      const target = pickTarget;
      pickTarget = null;
      map.getContainer().classList.remove('is-picking');
      const bannerPrompt = mapPickBanner?.querySelector('span');
      if (bannerPrompt) bannerPrompt.textContent = t().loading;
      const { lng, lat } = e.lngLat;
      pickAbort?.abort();
      const ac = new AbortController();
      pickAbort = ac;
      const timer = window.setTimeout(() => ac.abort(), 4000);
      reverseGeocode(lng, lat, ac.signal)
        .then((place) => {
          window.clearTimeout(timer);
          if (ac.signal.aborted) return;
          pickAbort = null;
          cancelPickOnMap(false);
          const chosen = place
            ? { ...place, lat, lon: lng }
            : placeFromLonLat(lng, lat, formatCoordLabel(lng, lat));
          planFromPlace(chosen, target);
        })
        .catch(() => {
          window.clearTimeout(timer);
          if (pickAbort !== ac) return;
          pickAbort = null;
          cancelPickOnMap(false);
          planFromPlace(placeFromLonLat(lng, lat, formatCoordLabel(lng, lat)), target);
        });
      return;
    }
    if (mapPinCard) closeMapPoint();
    if (!bundlePicker.hidden) {
      closeBundlePicker();
      return;
    }
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const layers = clickable();
    if (!layers.length) return;
    const hits = map.queryRenderedFeatures(hitBox(e.point, coarse), { layers });

    // 1. Active planned journey takes precedence while Plan is open.
    const itinLayers = activeItineraryLayers();
    if (itinLayers.length) {
      const changeHit = hits.find(
        (f) => f.layer.id === 'itinerary-changes' || f.layer.id === 'itinerary-change-numbers',
      );
      if (changeHit) {
        closeBundlePicker();
        focusPlannerPart({ kind: 'change', index: Number(changeHit.properties.number) });
        return;
      }
      const legHit = hits.find(
        (f) =>
          f.layer.id === 'itinerary-leg-badges' ||
          f.layer.id === 'itinerary-transit' ||
          f.layer.id === 'itinerary-bike' ||
          f.layer.id === 'itinerary-walk',
      );
      if (legHit) {
        closeBundlePicker();
        focusPlannerPart({ kind: 'leg', index: Number(legHit.properties.leg) });
        return;
      }
      const altHit = hits.find((f) => f.layer.id === 'itinerary-alt-line');
      if (altHit) {
        closeBundlePicker();
        selectPlannerItinerary(Number(altHit.properties.altIndex));
        return;
      }
    }

    if (shownItinerary && state.tab === 'plan') {
      if (focusedJourneyPart) focusPlannerPart(null);
      return;
    }
    if (state.tab === 'explore' && liveTrains.openAt(e, true)) return;
    const streetLines = sharedStreetLines(hits);
    const badgeLayers = ['route-badges', 'bus-route-badges'].filter((id) => map.getLayer(id));
    const badgeHits = map.queryRenderedFeatures(hitBox(e.point), {
      layers: badgeLayers,
    });
    const badgeIds = new Set(badgeHits.map((f) => String(f.properties.line)));
    if (!streetLines.length && badgeIds.size === 1) {
      const badge = byId.get([...badgeIds][0]);
      if (badge) {
        closeBundlePicker();
        select(badge.id);
        return;
      }
    }
    const hasRoute = hits.some(
      (f) =>
        routeLayers.includes(f.layer.id) ||
        f.layer.id === 'route-badges' ||
        f.layer.id === 'bus-route-badges' ||
        f.layer.id === 'ld-count-badges',
    );
    const station = findStationHit(hits, {
      stationLayers: STATION_LAYERS,
      point: e.point,
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      hasRoute,
      project: (coordinates) => map.project(coordinates),
    });
    if (station) {
      closeBundlePicker();
      openStation(stationOf(station));
      return;
    }

    const disruption = hits.find((f) => DISRUPTION_HIT_LAYER_IDS.includes(f.layer.id));
    if (disruption) {
      closeBundlePicker();
      showDisruption(String(disruption.properties.id));
      return;
    }

    const closure = hits.find((f) => CLOSURE_HIT_LAYER_IDS.includes(f.layer.id));
    if (closure) {
      closeBundlePicker();
      showClosure(parseClosure(closure.properties, closure.geometry.type === 'Point', timetable));
      return;
    }

    if (state.tab === 'explore' && liveTrains.openAt(e)) return;

    if (streetLines.length) {
      openBundlePicker(streetLines, e.point);
      return;
    }
    const routeLines = routeRecords(hits, true).sort(
      (a, b) => Number(badgeIds.has(b.id)) - Number(badgeIds.has(a.id)) || compareLines(a, b),
    );
    if (routeLines.length === 0) {
      select(null);
      return;
    }

    if (routeLines.length === 1) {
      closeBundlePicker();
      select(routeLines[0].id);
      return;
    }

    openBundlePicker(routeLines, e.point);
  });

  /**
   * The route actually pointed at. Lanes of a bundle sit a few pixels apart, so
   * the search widens in steps: taking the topmost hit of one generous box
   * would light a neighbour. Only called once that box is known to hold a route.
   */
  function nearestRoute(point: { x: number; y: number }) {
    const layers = routeLayers.filter((id) => map.getLayer(id));
    for (const r of [0.5, 3]) {
      const [hit] = map.queryRenderedFeatures(
        [
          [point.x - r, point.y - r],
          [point.x + r, point.y + r],
        ],
        { layers },
      );
      if (hit) return hit;
    }
  }

  // Hit-testing is the costly part of a hover, so it runs at most once a frame,
  // against the latest pointer position.
  let hoverPoint: { x: number; y: number } | null = null;
  let hoverFrame = 0;

  function cancelHover() {
    window.cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
  }

  function scheduleMapHover() {
    if (!hoverPoint) return;
    hoverFrame ||= window.requestAnimationFrame(() => {
      hoverFrame = 0;
      if (hoverPoint) updateHover(hoverPoint);
    });
  }

  map.on('mousemove', (e) => {
    if (window.matchMedia('(hover: none)').matches) return;
    // A marker over the map answers for itself.
    if (e.originalEvent.target !== map.getCanvas()) return;
    hoverPoint = e.point;
    scheduleMapHover();
  });
  map.on('sourcedata', (e) => {
    if (e.sourceId === LIVE_TRAIN_CAPSULES && e.isSourceLoaded && hoverPoint) {
      // Recheck after the moving symbols have been placed for the next frame.
      void map.once('render', scheduleMapHover);
    }
  });

  function updateHover(point: { x: number; y: number }) {
    if (map.isMoving()) {
      hideHoverTip();
      return;
    }
    if (!bundlePicker.hidden) return;
    const capsule = state.tab === 'explore' ? liveTrains.capsuleAt(point) : undefined;
    if (capsule) {
      map.getCanvas().style.cursor = 'pointer';
      setHoveredLine(capsule.lineId);
      if (capsule.details) {
        const { label, stop, time } = capsule.details;
        showTip(
          JSON.stringify(['train', label, stop, time]),
          `<strong>${esc(label)}</strong><span class="map-hover-tip-name">${esc(stop)}</span><span>${esc(time)}</span>`,
          point,
        );
      } else {
        hoverTip.hidden = true;
      }
      return;
    }
    const layers = clickable();
    if (!layers.length) {
      map.getCanvas().style.cursor = '';
      hideHoverTip();
      return;
    }
    const hits = map.queryRenderedFeatures(hitBox(point, false), { layers });
    map.getCanvas().style.cursor = hits.length ? 'pointer' : '';

    if (shownItinerary && state.tab === 'plan') {
      hideHoverTip();
      const alt = hits.find((f) => f.layer.id === 'itinerary-alt-line');
      linkAlternative(alt ? Number(alt.properties.altIndex) : null);
      return;
    }
    const hasRoute = hits.some(
      (f) =>
        routeLayers.includes(f.layer.id) ||
        f.layer.id === 'route-badges' ||
        f.layer.id === 'bus-route-badges' ||
        f.layer.id === 'ld-count-badges',
    );
    const stationOrClosure = resolveStationOrClosure(hits, {
      stationLayers: STATION_LAYERS,
      closureLayers: [...CLOSURE_HIT_LAYER_IDS, ...DISRUPTION_HIT_LAYER_IDS],
      point,
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      hasRoute,
      project: (coordinates) => map.project(coordinates),
    });
    if (stationOrClosure) {
      if (stationOrClosure.kind === 'station' && stationOrClosure.name)
        showStopHoverTip(stationOrClosure.name, point);
      else hideHoverTip();
      return;
    }
    const streetLines = sharedStreetLines(hits);
    if (streetLines.length) {
      showStreetHoverTip(streetLines, point);
      return;
    }
    const inReach = hits.find((f) => routeStrokeLayers.has(f.layer.id));
    if (!inReach) {
      hideHoverTip();
      return;
    }
    const routeHit = nearestRoute(point) ?? inReach;
    const rec = byId.get(String(routeHit.properties.line));
    if (!rec) {
      hideHoverTip();
      return;
    }
    setHoveredLine(rec.id);
    showLineHoverTip(rec, point);
  }

  map.getCanvas().addEventListener('mouseleave', () => {
    hoverPoint = null;
    cancelHover();
    if (bundlePicker.hidden) hideHoverTip();
  });
  // `pointerleave`, which comes before a label's own `pointerenter`.
  map.getCanvas().addEventListener('pointerleave', () => linkAlternative(null));
  map.on('movestart', () => {
    cancelHover();
    hideHoverTip();
    closeBundlePicker();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !bundlePicker.hidden) closeBundlePicker();
  });

  function showClosure(record: ClosureRecord, initial?: number) {
    resetTrace();
    hideHoverTip();
    returnStation = null;
    const hadSelection = state.selected !== null;
    state.selected = null;
    shownStation = null;
    shownClosure = record.id;
    if (!timetable && !record.notices.length && record.effect === 'closed' && !record.point) {
      void timetableRequest.then((index) => {
        const notices = index
          .get(record.day + '/' + record.id)
          ?.filter((n) => record.serviceIds.includes(n.line));
        if (notices?.length && shownClosure === record.id) showClosure({ ...record, notices });
      });
    }
    supersedeDepartures();
    if (hadSelection) applySelection();
    const departures: ConstructionDeparture[] = record.notices.flatMap((train) => {
      const line = byId.get(train.line);
      return line ? [{ train, line }] : [];
    });
    const plan = servicePlan(record);
    departures.sort((a, b) => a.train.departure.localeCompare(b.train.departure));
    function alternatives({ train }: ConstructionDeparture) {
      if (!train.endpoints) return;
      const place = (index: 0 | 1): Place => {
        const [lon, lat] = index === 0 ? train.usual[0] : train.usual.at(-1)!;
        return { name: train.endpoints![index], lon, lat, area: '', kind: 'PLACE', stopId: null };
      };
      closeClosure();
      setTab('plan');
      setChrome('full');
      planAlternative(place(0), place(1), record.day, train.departure);
    }
    function onTrace(chosen: ConstructionDeparture | null) {
      const returnFocus =
        document.activeElement instanceof HTMLElement &&
        document.activeElement.matches(
          '.impact-row:focus-visible, .impact-overview:focus-visible, .construction-tag:focus-visible',
        );
      clearTrace?.();
      clearTrace = null;
      renderClosurePanel(record, {
        onClose: closeClosure,
        departures,
        chosen,
        onTrace,
        alternatives,
        plan,
      });
      revealSheet();
      if (returnFocus) {
        document
          .querySelector<HTMLElement>(
            chosen ? '#detail .impact-row[aria-pressed="true"]' : '#detail .impact-row',
          )
          ?.focus({ preventScroll: true });
      }
      if (departures.length || plan?.diversion) {
        clearTrace = drawConstruction(
          map,
          departures,
          chosen,
          onTrace,
          import.meta.env.DEV && record.id === 'demo'
            ? 'Fictional example'
            : formatDate(record.day) || 'Undated notice',
          chosen ? undefined : plan?.diversion,
          record.id,
        );
        applyRouteEmphasis();
      }
    }
    const automatic = departures.find((d) => d.train.inferred);
    onTrace(
      initial === undefined
        ? plan?.diversion
          ? null
          : (automatic ?? null)
        : (departures[initial] ?? null),
    );
    persist();
  }

  function closeClosure() {
    if (!shownClosure) return;
    resetTrace();
    shownClosure = null;
    supersedeDepartures();
    // Re-rendering the (empty) line panel is what closes the slot, and it also
    // restores a line panel if one is somehow still selected.
    applySelection();
    restoreSheet();
  }

  /**
   * The station record behind a mark.
   *
   * A mark carries only what drawing it takes - the run of lines that bar
   * covers, and the name - because a junction has one per corridor and copying
   * a station's whole record onto each of them would be paid for in every tile.
   * The rest is read back out of the tiles that are already loaded: the mark is
   * on screen, so the station it belongs to is in one of them. If it somehow is
   * not, the mark's own properties are a working subset.
   */
  function stationOf(f: MapGeoJSONFeature): StationRecord {
    const mark = (f.geometry as GeoJSON.Point).coordinates as [number, number];
    const props = f.properties as Record<string, string>;
    const id = props.station;
    if (!id) return stationRecord(props, mark, byId);
    const indexed = stationIndex.get(id);
    if (indexed) return indexedStation(indexed, byId);
    const [hit] = map.querySourceFeatures('rail', {
      sourceLayer: 'stations',
      filter: ['==', ['get', 'id'], id],
      validate: false,
    });
    if (!hit) return stationRecord(props, mark, byId);
    return stationRecord(
      hit.properties,
      // The station's own position, not the mark's, for anything that is about
      // the place rather than about the symbol - a journey planned from here
      // starts at the station, however far along the corridor its bar sits.
      (hit.geometry as GeoJSON.Point).coordinates as [number, number],
      byId,
    );
  }

  /**
   * Open a station in the inspector and fill the same column a
   * line or a closure would use. `revealSheet` brings a map-only phone back to
   * the peek, so the panel it just built is one tap from being read.
   */
  function openStation(station: StationRecord, { centerMap = true } = {}) {
    stationRequest++;
    refreshCoverage();
    hideHoverTip();
    returnStation = null;
    const sameStation =
      shownStation &&
      (station.id
        ? station.id === shownStation.id
        : !shownStation.id &&
          station.name === shownStation.name &&
          station.at[0] === shownStation.at[0] &&
          station.at[1] === shownStation.at[1]);
    if (!sameStation) supersedeDepartures();

    const hadSelection = state.selected !== null;
    state.selected = null;
    resetTrace();
    shownClosure = null;
    shownStation = station;
    if (hadSelection) applySelection();
    renderStationPanel(station, {
      onClose: closeStation,
      onDirections: (dir, st) => planFrom(st, dir),
      loadDepartures: (container) => loadDepartures(container, station),
      loadFacilities: (container) => loadFacilities(container, station),
    });
    revealSheet();
    if (centerMap) focusSearchResult(station.at, 12);
    persist();
  }

  let facilitiesAbort: AbortController | null = null;
  function loadFacilities(container: HTMLElement, station: StationRecord) {
    facilitiesAbort?.abort();
    if (!station.uicRef) return;
    const controller = new AbortController();
    facilitiesAbort = controller;
    void fetchStationFacilities(station.uicRef, controller.signal)
      .then((data) => {
        if (controller.signal.aborted || !data || !container.isConnected) return;
        renderStationFacilities(container, data);
      })
      .catch(() => {});
  }

  function closeStation() {
    stationRequest++;
    facilitiesAbort?.abort();
    facilitiesAbort = null;
    if (!shownStation) return;
    shownStation = null;
    supersedeDepartures();
    // Re-rendering the (empty) line panel is what closes the slot.
    applySelection();
    restoreSheet();
  }

  /**
   * Hand a station to the planner as one end of a journey.
   *
   * The reader has asked to plan, so when this returns the planner has to be
   * usable. The station gives up the shared workspace slot before the planner
   * opens. Closing it restores the prior sheet size, then this explicit action
   * unfolds peek or map-only to working size,
   * while `expanded` is left alone because it is already readable.
   */
  function planFromPlace(place: Place, dir: 'from' | 'to') {
    select(null);
    setTab('plan');
    if (state.chrome === 'hidden' || state.chrome === 'peek') setChrome('full');
    setPlannerPlace(dir, place);
    // Focus the empty counterpart, or the field just filled when both are set.
    const fields = document.querySelectorAll<HTMLInputElement>('.plan-root .plan-field input');
    const filled = dir === 'from' ? 0 : 1;
    const counterpart = fields[1 - filled];
    const next = counterpart && !counterpart.value.trim() ? counterpart : fields[filled];
    // With both ends set a phone has its answer coming; a keyboard would hide it.
    if (!(state.plan.from && state.plan.to && window.matchMedia(PHONE).matches)) next?.focus();
    else document.querySelector<HTMLElement>('.plan-back')?.focus({ preventScroll: true });
    persist();
  }

  function planFrom(station: StationRecord, dir: 'from' | 'to') {
    planFromPlace(stationToPlace(station), dir);
  }

  /** Fetches and renders the departure board into an already-open inspector. */
  function loadDepartures(container: HTMLElement, station: StationRecord, refresh = false) {
    // A departure names its service only by ref, so a score is attached where
    // exactly one line at this station carries it. Long-distance services are
    // numbered by train, not by line, and are never matched this way.
    const scoreOf = (d: Departure) => {
      const matches = station.lines.filter(
        (line) =>
          d.lineModes.includes(line.mode) &&
          normaliseLineRef(line.ref) === normaliseLineRef(d.line),
      );
      return matches.length === 1 ? matches[0].id : null;
    };

    // Each board supersedes the last: a slow response for a station the reader
    // has already left must not paint under the one they are looking at now.
    // `liveToken` identifies the request currently allowed to write.
    supersedeDepartures();
    const token = liveToken;
    const controller = new AbortController();
    liveController = controller;
    // The API has no timeout of its own; abort a request that never
    // resolves rather than leave the board loading forever.
    const timer = window.setTimeout(() => controller.abort(), 8000);

    // Departure badges are painted from the lines this station serves, so a
    // board under the "lines serving this station" row uses the same colour for
    // the same line - the feed's own colour is only a fallback for services the
    // map does not draw (see Departure.colour).
    const stationColours = new Map(station.lines.map((l) => [normaliseLineRef(l.ref), l.colour]));
    const colourOf = (d: Departure) => stationColours.get(normaliseLineRef(d.line)) ?? d.colour;

    const busOnly = station.lines.length > 0 && station.lines.every((l) => isBusMode(l.mode));
    const hasTrains = station.lines.some(
      (l) => !['tram', 'subway', 'coach', 'bustrunk', 'bus'].includes(l.mode),
    );
    const lookBack = hasTrains && station.stopId.startsWith('de-');
    const at = { name: station.name, lon: station.at[0], lat: station.at[1] };
    // `settled` once nobody else is still to be asked for live times.
    const board = (rows: Departure[], settled = true) => {
      if (!rows.length) return `<p class="muted">${t().noDepartures}</p>`;
      // A cancellation is live news too.
      const silent = settled && !rows.some((d) => d.realTime || d.cancelled);
      return (
        (silent ? `<p class="muted">${t().departuresNoLive}</p>` : '') +
        rows.map((d) => departureRow(d, colourOf(d), station.name, scoreOf(d))).join('')
      );
    };

    const scheduleRefresh = () => {
      if (!lookBack || token !== liveToken || !container.isConnected) return;
      liveRefresh = window.setTimeout(() => {
        if (document.hidden || !container.getClientRects().length) scheduleRefresh();
        else loadDepartures(container, station, true);
      }, 60_000);
    };
    if (!refresh) container.innerHTML = `<p class="muted">${t().loadingDepartures}</p>`;

    const resolveStop = async () => {
      if (station.stopId) return station.stopId;
      if (!busOnly) return '';
      const resolved = await resolveBusStopId(
        station.at[0],
        station.at[1],
        station.name,
        controller.signal,
      );
      if (resolved) station.stopId = resolved;
      return resolved ?? '';
    };

    resolveStop()
      .then((stopId) =>
        stopId
          ? fetchDepartures(stopId, controller.signal, 6, lookBack, at, busOnly)
          : Promise.resolve([]),
      )
      .then(async (departures) => {
        window.clearTimeout(timer);
        if (token !== liveToken) return; // superseded - the inspector has moved on
        // Built before marking anything "used": if a malformed entry makes
        // departureRow throw, this rejects and falls to .catch below instead
        // of crediting Transitous for a board that never actually rendered.
        const paint = (rows: Departure[], settled = true) => {
          container.innerHTML = board(rows, settled);
          markLiveDataUsed();
          updateDepartureScores();
        };
        const fallback = lookBack ? boardRows(departures) : departures;
        // Keep showing the previous reconciled board while a refresh is in flight.
        // DB is still to be asked, except where this is a tram or U-Bahn board.
        if (!refresh) paint(fallback, false);
        if (!departures.length && !hasTrains) {
          if (refresh) paint(fallback);
          return;
        }
        const rows = await liveBoard(departures, at, new Date(), hasTrains);
        if (token !== liveToken) return;
        paint(rows ?? fallback);
        if (rows) markDbLiveUsed();
      })
      .catch(async (err: unknown) => {
        window.clearTimeout(timer);
        if (token !== liveToken) return;
        // Quiet degrade either way - the inspector works without departures,
        // with a retry scoped to this station. But only a LiveDataError (a bad
        // status, a network failure, an unparseable body - see live.ts) or
        // our own timeout abort is an *expected* reason for this to fail.
        // Anything else is a bug in the render path, and swallowing it here
        // would make every future call look identical to "the API is down"
        // with nothing anywhere pointing at the real cause.
        const expected =
          err instanceof LiveDataError ||
          (err instanceof DOMException && err.name === 'AbortError');
        if (!expected) console.error('[live] departures render failed unexpectedly:', err);
        container.innerHTML = `<p class="muted">${t().departuresUnavailable}</p>`;
        const retry = document.createElement('button');
        retry.className = 'text-action';
        retry.textContent = t().retry;
        retry.onclick = () => loadDepartures(container, station);
        container.appendChild(retry);
        // DB's trains are better than none. The way to ask again stays, for the
        // trams and the rest that only Transitous has.
        if (!expected || !hasTrains) return;
        const rows = await liveBoard([], at);
        if (!rows?.length || token !== liveToken) return;
        const live = board(rows);
        markDbLiveUsed();
        const hadFocus = document.activeElement === retry;
        container.innerHTML = live;
        container.appendChild(retry);
        if (hadFocus) retry.focus({ preventScroll: true });
        updateDepartureScores();
      })
      .finally(scheduleRefresh);
  }

  map.on('moveend', () => {
    const c = map.getCenter();
    state.center = [c.lng, c.lat];
    state.zoom = map.getZoom();
    // A legend row held open by a toggle belongs to the view it was toggled in.
    unpinModes();
    persist();
  });

  // --- chrome ---------------------------------------------------------------

  const plannerHost: PlannerHost = {
    state: state.plan,
    onItinerary: drawItinerary,
    onItineraryTimes: relabelItinerary,
    onFocus: (focus) => {
      void focusJourneyPart(focus);
    },
    onHover: showHoverRoute,
    persist,
    onRoutingUsed: (itineraries) => {
      const hasBRouter = itineraries.some((it) => it.legs.some((leg) => Boolean(leg.bikeSummary)));
      const hasTransitous = itineraries.some((it) =>
        it.legs.some((leg) => !leg.bikeSummary),
      );
      if (hasTransitous) {
        routingUsed = true;
        transitousAttribution.hidden = false;
        setRoutingAttributionUsed();
      }
      if (hasBRouter) {
        brouterAttribution.hidden = false;
        credit('bikeRouting');
        setBikeRoutingAttributionUsed();
      }
      refreshCoverage();
      void scoreJourneys(itineraries);
    },
    onDbLiveUsed: () => markDbLiveUsed(),
    onEstimatesUsed: () => markPunctualityUsed(),
    onDisruptionsUsed: () => credit('disruptions'),
    onRetimed: () => {
      // The labels are made anew; keep the keyboard on the same journey's.
      const focused = (document.activeElement as HTMLElement | null)?.dataset.alt;
      drawAltLabels();
      if (focused === undefined) return;
      document
        .querySelector<HTMLElement>(`.map-alt-label[data-alt="${focused}"]`)
        ?.focus({ preventScroll: true });
    },
    onPickOnMap: startPickOnMap,
  };

  renderChrome({
    registry,
    byId,
    state,
    plannerHost,
    onExplore: () => {
      setTab('explore');
      applySelection();
      persist();
    },
    onToggleMode: (mode: Mode, on: boolean) => {
      if (on) state.modes.add(mode);
      else state.modes.delete(mode);
      applyFilters();
    },
    onOperators: (filter) => {
      state.operators = filter;
      if (!drawsEveryOperator(filter)) void loadStationIndex();
      applyFilters();
    },
    onToggleClosures: (on) => {
      state.closures = on;
      applyClosures();
    },
    onZoom: (step) => {
      if (step > 0) map.zoomIn();
      else map.zoomOut();
    },
    onSheetMode: (mode) => setChrome(mode),
    onSheetResize: () => {
      chromeBeforeSelection = null;
      map.resize();
    },
    onRestore: () => setHidden(false),
    onSelect: (id, stationName) => {
      const line = byId.get(id);
      if (!line) return;
      if (!state.modes.has(line.mode) || !operatorShown(state.operators, line.operator)) {
        state.modes.add(line.mode);
        state.operators = withOperator(state.operators, line.operator, true);
        applyFilters();
      }
      select(id, stationName);
    },
    onLocateLine: locateLine,
    onFocusStation: focusLineStation,
    loadLineStations,
    onRetryScores: () => refreshCoverage(true),
    onOpenClosure: showClosure,
    onOpenDisruption: showDisruption,
    onToggleDisruptions: (on) => {
      state.disruptions = on;
      applyDisruptions();
    },
    onOpenStation: (station) => {
      if (!station.partial) return openStation(station);
      // A result clicked before the ids arrived: open it once they have, unless
      // the reader has picked something else meanwhile.
      const request = ++stationRequest;
      const before = [state.selected, state.tab, shownStation, shownClosure];
      void loadStationIndex().then(() => {
        const now = [state.selected, state.tab, shownStation, shownClosure];
        if (request !== stationRequest || now.some((value, i) => value !== before[i])) return;
        openStation(completeStation(station));
      });
    },
    onOpenPlace: (place) => {
      focusSearchResult([place.lon, place.lat], 13, 500);
      if (
        window.matchMedia('(max-width: 820px)').matches &&
        (state.tab === 'plan' || document.querySelector('#detail.open'))
      ) {
        setChrome('peek');
      }
      openMapPoint(place.lon, place.lat, place);
    },
    onDirectionsTo: (place) => planFromPlace(place, 'to'),
    // What a result shows first, then the rest, which opening one needs.
    loadSearchStations: () =>
      loadStationSearch().then(() => {
        void loadStationIndex();
      }),
    searchStations: (q) =>
      searchReady
        ? searchStations(map, q, byId, stationData.length ? stationData : searchData)
        : null,
    nationwideStations: () => searchData.length > 0,
  });

  // The operator marks, alongside the map rather than before it: the panel is
  // complete without them and a rider watching a map draw should not wait on a
  // manifest of logos.
  void loadLogos(BASE).then(setOperatorLogos);

  // Before the first tile is requested, so the layers are final by the time
  // anything is parsed for them.
  void map.once('style.load', () => {
    applyFilters();
    applyClosures();
    addDisruptionLayers();
    ensureItineraryLayers();
    applySelection();
  });

  void timetableRequest.then((index) => {
    timetable = index;
    if (index.size && map.loaded()) countClosures();
  });
  map.on('load', () => {
    // Retry once if a saved operator filter could not load the station index before startup.
    if (!stationData.length && !drawsEveryOperator(state.operators)) void loadStationIndex();
    // Once the map is drawn, so that opening a line waits for one request, not two.
    void map.once('idle', () => void prefetchPunctuality(BASE));
    readClosureDay();
    // A project link can open only a matching restriction in the loaded snapshot.
    if (requestedPlan && state.closures && !state.selected && state.tab === 'explore') {
      // Below the closure layers' first zoom the tiles hold no closures to
      // match, and the reader would see nothing of the one found.
      if (map.getZoom() < CLOSURE_MINZOOM) map.jumpTo({ zoom: CLOSURE_MINZOOM });
      void map.once('idle', () => {
        if (
          shownClosure ||
          shownStation ||
          state.selected ||
          !state.closures ||
          state.tab !== 'explore'
        )
          return;
        for (const f of map.querySourceFeatures('rail', { sourceLayer: 'closures' })) {
          const record = parseClosure(f.properties, f.geometry.type === 'Point', timetable);
          if (
            servicePlan(record)?.id === requestedPlan ||
            (record.id === requestedPlan && record.effect === 'closed')
          ) {
            showClosure(record);
            break;
          }
        }
      });
    }
    document.body.classList.add('ready');
    if (import.meta.env.DEV && location.pathname === '/construction-demo' && state.closures) {
      void import('./construction-demo.ts').then(({ demoRecord, addDemoWorks }) => {
        if (!shownClosure && !shownStation && !state.selected && state.closures) {
          showClosure(demoRecord, 1);
          removeExample = addDemoWorks(map);
        }
      });
    }
    // A shared link that names both ends carries no geometry, only the query
    // that produced it, so the journey has to be asked for again to be drawn.
    if (state.tab === 'plan') restorePlannerResult();
  });

  /**
   * The day the closure overlay describes, taken from the tiles themselves so
   * the sidebar cannot claim a freshness the data does not have.
   *
   * Read from *source* features rather than rendered ones: the minor tier is
   * not drawn below zoom 10 and neither tier below 6, and the note should still
   * say which day the overlay is from at national zoom.
   *
   * Source features only exist once a tile covering the view has loaded, so
   * this retries - on `idle`, which is one attempt per settled view rather than
   * one per tile - and gives up after a few. Giving up is the answer for a
   * build with no closure layer at all: there is no day to state, the note
   * stays hidden, and nothing keeps querying the source for the rest of the
   * session on the off-chance.
   */
  function readClosureDay() {
    let attempts = 0;
    const read = () => {
      // The tiles of the zooms that draw no closures carry only their day.
      const [feature] = ['closures', 'closuredays'].flatMap((sourceLayer) =>
        map.querySourceFeatures('rail', { sourceLayer }),
      );
      const day = feature?.properties?.day as unknown;
      if (typeof day === 'string' && day) {
        setClosureDay(day);
        return true;
      }
      return ++attempts >= 5;
    };
    const onIdle = () => {
      if (read()) map.off('idle', onIdle);
    };
    map.on('idle', onIdle);
  }

  map.on('error', (e) => console.error('[map]', e.error));

  // Exposed for automated visual checks.
  (window as unknown as { __map: MLMap }).__map = map;
}

function indexedStation(st: StationIndexEntry, byId: Map<string, LineRecord>): StationRecord {
  return {
    ...st,
    lines: st.lines
      .map((id) => byId.get(id))
      .filter((line): line is LineRecord => !!line)
      .sort(compareLines),
  };
}

function searchStations(
  map: MLMap,
  query: string,
  byId: Map<string, LineRecord>,
  index: StationIndexEntry[],
): StationRecord[] {
  const q = stationSearchKey(query);
  if (q.length < 2) return [];
  const records = new Map<string, StationRecord & { rank: number }>();
  index.forEach((st, row) => {
    if (!stationSearchKey(st.name).includes(q)) return;
    // Rows from the search file alone have no id yet.
    records.set(st.id || `row ${row}`, {
      ...indexedStation(st, byId),
      partial: !st.id,
      rank: st.rank,
    });
  });
  // Old deployments or a failed index request can still search loaded tiles.
  const features =
    index.length || !map.getSource('rail')
      ? []
      : map.querySourceFeatures('rail', { sourceLayer: 'stations' });
  for (const f of features) {
    const p = f.properties as Record<string, string>;
    if (!stationSearchKey(String(p.name ?? '')).includes(q)) continue;
    const st = stationRecord(
      p,
      (f.geometry as GeoJSON.Point).coordinates as [number, number],
      byId,
    );
    const key = st.id || st.name;
    if (!records.has(key)) records.set(key, { ...st, rank: Number(p.rank) || 0 });
  }
  const center = map.getCenter();
  const distance = (st: StationRecord) => Math.hypot(st.at[0] - center.lng, st.at[1] - center.lat);
  return [...records.values()]
    .sort((a, b) => {
      const score = (st: StationRecord) =>
        stationSearchKey(st.name) === q ? 2 : stationSearchKey(st.name).startsWith(q) ? 1 : 0;
      return (
        score(b) - score(a) ||
        a.rank - b.rank ||
        b.lines.length - a.lines.length ||
        distance(a) - distance(b)
      );
    })
    .slice(0, 8);
}

/**
 * A station's tile properties as the inspector needs them.
 *
 * A stop mark carries only what drawing it takes - the run of lines that bar
 * covers, and the name - so this is also called with a station source feature
 * read back out of a loaded tile. The line ids resolve against the registry,
 * which is what turns them into badges; an id the registry does not know is
 * dropped rather than rendered as a blank chip.
 */
function stationRecord(
  p: Record<string, string>,
  at: [number, number],
  byId: Map<string, LineRecord>,
): StationRecord {
  return {
    id: String(p.station ?? p.id ?? ''),
    name: stopNameOf(p),
    uicRef: String(p.uic_ref ?? ''),
    stopId: String(p.stopId ?? ''),
    at,
    lines: String(p.lines ?? '')
      .split(',')
      .filter(Boolean)
      .map((id) => byId.get(id))
      .filter((l): l is LineRecord => !!l)
      .sort(compareLines),
  };
}

/** Departure text (headsigns, line refs) comes from an external API - escape
 *  it before it lands in innerHTML, unlike the tile-sourced strings above
 *  which are our own build output. */
function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

function formatTime(date: Date, tz: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: tz ?? undefined,
  }).format(date);
}

function departureRow(
  d: Departure,
  colour: string | null,
  station: string,
  scoreLine: string | null | undefined,
): string {
  const s = t();
  const score = scoreLine
    ? `<span class="dep-score" data-score-line="${esc(scoreLine)}" data-station="${esc(station)}" hidden></span>`
    : '';
  const platform = d.track && (d.trackUsual ? s.platformUsual(d.track) : s.platform(d.track));
  const track = platform
    ? d.trackWas
      ? `<span class="dep-track is-moved">${esc(`${platform} (${s.platformWas(d.trackWas)})`)}</span>`
      : `<span class="dep-track">${esc(platform)}</span>`
    : '';
  const notes = noteTexts(d.notes);
  const note = notes.length ? `<span class="dep-note">${esc(notes.join(' · '))}</span>` : '';
  // No colour anywhere for this service (a feed that doesn't set one, for a
  // line off this map) leaves the badge on its neutral CSS default.
  const lineStyle = colour ? ` style="background:${colour};color:${textOn(colour)}"` : '';

  if (d.cancelled) {
    const time = d.scheduled ? formatTime(d.scheduled, d.tz) : '';
    return `
      <div class="dep-row cancelled">
        <span class="dep-time">${time}</span>
        <span class="dep-line"${lineStyle}>${esc(d.line)}</span>
        <span class="dep-dest"><span class="dep-to">${esc(d.headsign)}</span>${note}${score}</span>
        ${track}
        <span class="dep-status">${s.cancelled}</span>
      </div>`;
  }

  // A delay under a minute reads as on-time - MOTIS timestamps carry
  // seconds, and rounding noise shouldn't make an on-time train look late.
  const pending = departureUnconfirmed(d, Date.now());
  const delayed = !pending && d.delayMinutes !== null && d.delayMinutes >= 1;
  const time = d.actual ?? d.scheduled;
  // `realTime` distinguishes a confirmed live estimate from a bare schedule -
  // shown as a quiet italic, since "no live data yet" is a different fact
  // from "on time" and shouldn't read the same as either that or a delay.
  const timeHtml = time
    ? `<span class="dep-time-value${d.realTime && !pending ? '' : ' scheduled-only'}"` +
      `${d.realTime || pending ? '' : ` title="${esc(s.scheduledOnly)}"`}>${formatTime(time, d.tz)}</span>` +
      (delayed ? ` <span class="dep-delay">+${d.delayMinutes}</span>` : '')
    : '';

  return `
    <div class="dep-row${delayed ? ' delayed' : ''}">
      <span class="dep-time">${timeHtml}</span>
      <span class="dep-line"${lineStyle}>${esc(d.line)}</span>
      <span class="dep-dest"><span class="dep-to">${esc(d.headsign)}</span>${pending ? `<span class="dep-note">${s.departureUnconfirmed}</span>` : ''}${note}${score}</span>
      ${track}
    </div>`;
}

main().catch((err) => {
  console.error(err);
  setStatus('Fehler beim Laden / Failed to load');
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch((error: unknown) => {
        console.warn('Service worker registration failed:', error);
      });
  });
}

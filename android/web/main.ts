import maplibregl, { type GeoJSONSource, type StyleSpecification } from 'maplibre-gl';
import { PMTiles, Protocol, type Source } from 'pmtiles';
import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  type BikeRouteOptions,
  type BikeRouteResponse,
} from '../../shared/bike-routing.ts';
import { LNVG, MODES, isBusMode } from '../../shared/lnvg.ts';
import type { StationIndexEntry } from '../../shared/station-index.ts';
import { bikeApiBaseUrl, fetchBikeCoverage, fetchBikeRoute } from '../../src/bike-routing.ts';
import { allOperators } from '../../src/operators.ts';
import { planFailure } from '../../src/plan-failure.ts';
import {
  renderBikeRouteSummaryDetail,
  renderBikeStyleControls,
} from '../../src/planner-bike-controls.ts';
import { installRailTapers } from '../../src/rail-tapers.ts';
import type { Registry } from '../../src/registry.ts';
import { placeFromLonLat, type Place } from '../../src/routing.ts';
import { createStationIndexLoader } from '../../src/station-index.ts';
import { stationSearchKey } from '../../src/station-search.ts';
import { registerPillImages } from '../../src/stopmarks.ts';
import { t } from '../../src/strings.ts';
import { buildStyle, RAIL_MAP_OPTIONS } from '../../src/style.ts';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
declare const __BUNDLE_BASEMAP__: boolean;

const BIKE_LEG_COLOUR = '#3b5266';
const ITINERARY_SOURCE = 'itinerary';

const base = new URL('./', location.href).href;
function bundledArchive(name: string): PMTiles {
  const archive = new URL(`tiles/${name}.pmtiles`, base);
  const source: Source = {
    getKey: () => archive.href,
    async getBytes(offset, length, signal) {
      const url = new URL(archive);
      url.search = new URLSearchParams({
        offset: String(offset),
        length: String(length),
      }).toString();
      const response = await fetch(url, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`${name} archive read failed (${response.status})`);
      const data = await response.arrayBuffer();
      if (data.byteLength !== length) throw new Error(`Incomplete ${name} archive read`);
      return { data };
    },
  };
  return new PMTiles(source);
}

const protocol = new Protocol();
protocol.add(bundledArchive('rail'));
if (__BUNDLE_BASEMAP__) protocol.add(bundledArchive('basemap'));
maplibregl.addProtocol('pmtiles', protocol.tile);

const style = buildStyle({
  base,
  hover: false,
  basemapUrl: `pmtiles://${base}tiles/basemap.pmtiles`,
});
if (!__BUNDLE_BASEMAP__) delete style.sources.basemap;
delete style.sources.bus;
const availableLayers = style.layers.filter(
  (layer) =>
    !('source' in layer && !style.sources[layer.source]) &&
    !('source-layer' in layer && layer['source-layer'] === 'closures'),
);
const availableLayerIds = new Set(availableLayers.map(({ id }) => id));
style.layers = availableLayers.filter(
  ({ id }) => !id.startsWith('taper-') || availableLayerIds.has(id.replace('taper-', 'route-')),
);
for (const name of ['land', 'lakes', 'rivers']) {
  style.sources[name] = { type: 'geojson', data: `${base}overview/${name}.geojson` };
}
const overviewLayers: StyleSpecification['layers'] = [
  { id: 'land', source: 'land', type: 'fill', paint: { 'fill-color': LNVG.ground } },
  { id: 'borders', source: 'land', type: 'line', paint: { 'line-color': '#c6cec3' } },
  { id: 'lakes', source: 'lakes', type: 'fill', paint: { 'fill-color': '#d5e3ed' } },
  { id: 'rivers', source: 'rivers', type: 'line', paint: { 'line-color': '#cde0ec' } },
];
const background = style.layers[0];
if (background.type === 'background') background.paint = { 'background-color': '#d5e3ed' };
style.layers.splice(1, 0, ...overviewLayers);

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const input = element<HTMLInputElement>('station-search');
const results = element('results');
const selection = element('selection');
const status = element('status');
const bikeToggle = element<HTMLButtonElement>('bike-toggle');
const bikePanel = element('bike-panel');
const bikeClear = element<HTMLButtonElement>('bike-clear');
const bikeEndpoints = element('bike-endpoints');
const bikeControlsHost = element('bike-controls');
const bikeCoverageHost = element('bike-coverage');
const bikeOutputHost = element('bike-output');
const stationFromBtn = element<HTMLButtonElement>('station-from');
const stationToBtn = element<HTMLButtonElement>('station-to');

let stations: StationIndexEntry[] = [];
let lineRefs = new Map<string, string>();
let marker: maplibregl.Marker | undefined;
let selectedStation: StationIndexEntry | null = null;

let bikeFrom: Place | null = null;
let bikeTo: Place | null = null;
let bikeOptions: BikeRouteOptions = { ...DEFAULT_BIKE_ROUTE_OPTIONS };
let bikeCustomizeOpen = false;
let bikeInFlight: AbortController | null = null;

function formatDurationMin(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function formatDistanceKm(metres: number): string {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

try {
  const map = new maplibregl.Map({
    container: 'map',
    style,
    center: [9.73, 52.38],
    zoom: 8.5,
    ...RAIL_MAP_OPTIONS,
    maxBounds: [
      [4, 46],
      [17, 56],
    ],
    attributionControl: false,
    canvasContextAttributes: { failIfMajorPerformanceCaveat: false },
  });
  registerPillImages(map);
  const view = {
    modes: new Set(MODES.filter((mode) => !isBusMode(mode))),
    operators: allOperators(),
    selected: null,
    quiet: 1,
  };
  installRailTapers(map, () => view, true);
  map.addControl(
    new maplibregl.AttributionControl({
      compact: false,
      customAttribution: __BUNDLE_BASEMAP__
        ? 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors (ODbL) · BRouter (MIT) · Natural Earth'
        : '© OpenStreetMap contributors (ODbL) · BRouter (MIT) · Natural Earth',
    }),
  );

  function ensureBikeLayers() {
    if (map.getSource(ITINERARY_SOURCE)) return;
    map.addSource(ITINERARY_SOURCE, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    map.addLayer({
      id: 'itinerary-casing',
      type: 'line',
      source: ITINERARY_SOURCE,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 8 },
    });
    map.addLayer({
      id: 'itinerary-bike',
      type: 'line',
      source: ITINERARY_SOURCE,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': BIKE_LEG_COLOUR, 'line-width': 4.5 },
    });
    map.addLayer({
      id: 'itinerary-endpoints',
      type: 'circle',
      source: ITINERARY_SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 6,
        'circle-color': ['case', ['==', ['get', 'role'], 'from'], '#ffffff', '#1a1a1a'],
        'circle-stroke-color': '#1a1a1a',
        'circle-stroke-width': 2.5,
      },
    });
  }

  function drawBikeRoute(response: BikeRouteResponse | null) {
    if (!map.isStyleLoaded()) return;
    ensureBikeLayers();
    const src = map.getSource<GeoJSONSource>(ITINERARY_SOURCE);
    if (!src) return;
    if (!response) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const coords = response.geometry;
    src.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: coords },
        },
        {
          type: 'Feature',
          properties: { role: 'from' },
          geometry: { type: 'Point', coordinates: coords[0] },
        },
        {
          type: 'Feature',
          properties: { role: 'to' },
          geometry: { type: 'Point', coordinates: coords[coords.length - 1] },
        },
      ],
    });
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    if (Number.isFinite(minLon)) {
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: { top: 140, bottom: 260, left: 32, right: 32 }, duration: 250 },
      );
    }
  }

  function createImportButton(label = 'Import .rd5 tile'): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bike-import-btn';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      const api = bikeApiBaseUrl();
      if (api) void fetch(`${api}/bike-import`, { cache: 'no-store' }).catch(() => {});
    });
    return btn;
  }

  async function refreshBikeCoverage(importNote?: string) {
    const coverage = await fetchBikeCoverage();
    bikeCoverageHost.replaceChildren();
    if (importNote) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = importNote;
      bikeCoverageHost.append(note);
    }
    if (!coverage || coverage.available) {
      bikeCoverageHost.hidden = !importNote;
      return;
    }
    bikeCoverageHost.hidden = false;
    const msg = document.createElement('p');
    msg.className = 'muted';
    msg.textContent = 'No offline bike routing tiles (.rd5) installed on this device yet.';
    bikeCoverageHost.append(msg, createImportButton());
  }

  function renderBikeControls() {
    bikeControlsHost.replaceChildren(
      renderBikeStyleControls({
        options: bikeOptions,
        customizeOpen: bikeCustomizeOpen,
        onToggleCustomize: (open) => {
          bikeCustomizeOpen = open;
        },
        onChange: (next) => {
          bikeOptions = next;
          renderBikeControls();
          if (bikeFrom && bikeTo) void runOfflineBikePlan();
        },
      }),
    );
  }

  function syncBikeEndpointsText() {
    if (bikeFrom && bikeTo) {
      bikeEndpoints.textContent = `${bikeFrom.name} → ${bikeTo.name}`;
    } else if (bikeFrom) {
      bikeEndpoints.textContent = `From ${bikeFrom.name} — choose destination`;
    } else if (bikeTo) {
      bikeEndpoints.textContent = `To ${bikeTo.name} — choose starting point`;
    } else {
      bikeEndpoints.textContent = 'Pick start and destination from stations or long-press the map.';
    }
  }

  async function runOfflineBikePlan() {
    if (!bikeFrom || !bikeTo) return;
    bikeInFlight?.abort();
    const ac = new AbortController();
    bikeInFlight = ac;
    bikeOutputHost.textContent = 'Calculating offline bike route…';
    try {
      const { response } = await fetchBikeRoute(bikeFrom, bikeTo, bikeOptions, ac.signal, true);
      if (ac.signal.aborted) return;
      drawBikeRoute(response);
      bikeOutputHost.replaceChildren();
      const headline = document.createElement('p');
      headline.className = 'bike-route-headline';
      headline.textContent = `${formatDurationMin(response.summary.durationS)} · ${formatDistanceKm(response.summary.distanceM)}`;
      bikeOutputHost.append(headline, renderBikeRouteSummaryDetail(response.summary));
      bikePanel.dataset.routeReady = 'true';
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      drawBikeRoute(null);
      const failure = planFailure(err, false);
      bikeOutputHost.replaceChildren();
      const msg = document.createElement('p');
      msg.className = 'muted';
      msg.textContent = t().planFailure(failure);
      bikeOutputHost.append(msg);
      if (failure.kind === 'out-of-coverage') {
        bikeOutputHost.append(createImportButton('Import missing .rd5 tile'));
      }
      delete bikePanel.dataset.routeReady;
    }
  }

  function openBikePanel() {
    selection.hidden = true;
    bikePanel.hidden = false;
    bikeToggle.setAttribute('aria-expanded', 'true');
    syncBikeEndpointsText();
    renderBikeControls();
    void refreshBikeCoverage();
  }

  bikeToggle.addEventListener('click', () => {
    if (bikePanel.hidden) openBikePanel();
    else {
      bikePanel.hidden = true;
      bikeToggle.setAttribute('aria-expanded', 'false');
    }
  });

  bikeClear.addEventListener('click', () => {
    bikeInFlight?.abort();
    bikeFrom = null;
    bikeTo = null;
    drawBikeRoute(null);
    bikeOutputHost.replaceChildren();
    delete bikePanel.dataset.routeReady;
    syncBikeEndpointsText();
  });

  stationFromBtn.addEventListener('click', () => {
    if (!selectedStation) return;
    bikeFrom = placeFromLonLat(selectedStation.at[0], selectedStation.at[1], selectedStation.name);
    openBikePanel();
    if (bikeFrom && bikeTo) void runOfflineBikePlan();
  });

  stationToBtn.addEventListener('click', () => {
    if (!selectedStation) return;
    bikeTo = placeFromLonLat(selectedStation.at[0], selectedStation.at[1], selectedStation.name);
    openBikePanel();
    if (bikeFrom && bikeTo) void runOfflineBikePlan();
  });

  function pickMapEndpoint(lng: number, lat: number) {
    const pt = placeFromLonLat(lng, lat, `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
    if (!bikeFrom) bikeFrom = pt;
    else bikeTo = pt;
    openBikePanel();
    if (bikeFrom && bikeTo) void runOfflineBikePlan();
  }

  map.on('contextmenu', (e) => {
    pickMapEndpoint(e.lngLat.lng, e.lngLat.lat);
  });

  // Touch long-press support (500 ms hold with <10 px travel) for Android WebView.
  let longPressTimer: number | null = null;
  let touchStart: { x: number; y: number } | null = null;
  const cancelLongPress = () => {
    if (longPressTimer !== null) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    touchStart = null;
  };
  const canvas = map.getCanvas();
  canvas.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      const touch = e.touches[0];
      const rect = canvas.getBoundingClientRect();
      const x = touch.clientX - rect.left;
      const y = touch.clientY - rect.top;
      touchStart = { x, y };
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        const lngLat = map.unproject([x, y]);
        pickMapEndpoint(lngLat.lng, lngLat.lat);
      }, 500);
    },
    { passive: true },
  );
  canvas.addEventListener(
    'touchmove',
    (e) => {
      if (!touchStart || e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      const touch = e.touches[0];
      const rect = canvas.getBoundingClientRect();
      const dx = touch.clientX - rect.left - touchStart.x;
      const dy = touch.clientY - rect.top - touchStart.y;
      if (Math.hypot(dx, dy) > 10) cancelLongPress();
    },
    { passive: true },
  );
  canvas.addEventListener('touchend', cancelLongPress, { passive: true });
  canvas.addEventListener('touchcancel', cancelLongPress, { passive: true });

  window.addEventListener('everyline:bike-coverage-changed', (event) => {
    const detail = (event as CustomEvent<{ ok?: boolean; tile?: string; error?: string }>).detail;
    const note =
      detail?.ok === false
        ? detail.error || 'Could not import .rd5 tile.'
        : detail?.tile
          ? `Imported ${detail.tile}.rd5`
          : undefined;
    void refreshBikeCoverage(note);
    if (detail?.ok !== false && bikeFrom && bikeTo) void runOfflineBikePlan();
  });

  map.on('error', (event) => {
    console.error(event.error);
    status.textContent = 'Part of the offline map could not load';
    status.dataset.error = 'true';
  });
  const routeLayers = style.layers.flatMap((layer) =>
    'source-layer' in layer && layer['source-layer'] === 'routes' ? [layer.id] : [],
  );
  const taperLayers = style.layers
    .filter((layer) => 'source' in layer && layer.source === 'smooth-tapers')
    .map((layer) => layer.id);
  const basemapLayers = style.layers
    .filter((layer) => 'source' in layer && layer.source === 'basemap')
    .map((layer) => layer.id);
  map.on('movestart', () => {
    delete status.dataset.mapReady;
    delete status.dataset.junctionsReady;
    delete status.dataset.basemapReady;
  });
  map.on('idle', () => {
    status.dataset.basemapReady = String(
      basemapLayers.length > 0 && map.queryRenderedFeatures({ layers: basemapLayers }).length > 0,
    );
    status.dataset.junctionsReady = String(
      map.queryRenderedFeatures({ layers: taperLayers }).length > 0,
    );
    if (map.queryRenderedFeatures({ layers: routeLayers }).length) {
      status.dataset.mapReady = 'true';
      if (status.dataset.error !== 'true' && !input.disabled && !input.value) {
        status.textContent = 'Offline rail map';
      }
    }
  });

  function select(station: StationIndexEntry) {
    selectedStation = station;
    results.hidden = true;
    bikePanel.hidden = true;
    bikeToggle.setAttribute('aria-expanded', 'false');
    input.blur();
    selection.hidden = false;
    element('station-name').textContent = station.name;
    const refs = [...new Set(station.lines.flatMap((id) => lineRefs.get(id) || []))];
    element('services').textContent = refs.length ? refs.join(' · ') : 'No bundled service list';
    marker ??= new maplibregl.Marker({ color: '#00806a' });
    marker.setLngLat(station.at).addTo(map);
    map.jumpTo({ center: station.at, zoom: Math.max(map.getZoom(), 12) });
    localStorage.setItem('everyline.station', station.id);
  }

  element('close').addEventListener('click', () => {
    selectedStation = null;
    selection.hidden = true;
    marker?.remove();
    localStorage.removeItem('everyline.station');
  });

  input.addEventListener('input', () => {
    const query = stationSearchKey(input.value);
    const matches = [];
    if (query) {
      for (const station of stations) {
        if (stationSearchKey(station.name).includes(query)) matches.push(station);
        if (matches.length === 8) break;
      }
    }
    results.replaceChildren(
      ...matches.map((station) => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = station.name;
        button.addEventListener('click', () => select(station));
        row.append(button);
        return row;
      }),
    );
    results.hidden = !matches.length;
    if (status.dataset.error !== 'true') {
      status.textContent = query && !matches.length ? 'No matching stations' : 'Offline rail map';
    }
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !results.hidden) {
      event.preventDefault();
      results.querySelector('button')?.click();
    }
  });

  const index = createStationIndexLoader({
    base,
    onIndexLoaded: (rows) => {
      stations = rows;
    },
  });
  void Promise.all([
    index.loadIndex(),
    fetch(`${base}lines.json`).then(async (response) => {
      if (!response.ok) throw new Error('Bundled line registry unavailable');
      const registry = (await response.json()) as Registry;
      lineRefs = new Map(registry.lines.map((line) => [line.id, line.ref || line.name]));
    }),
  ])
    .then(() => {
      if (!stations.length) throw new Error('Bundled station index unavailable');
      input.disabled = false;
      if (status.dataset.mapReady === 'true' && status.dataset.error !== 'true') {
        status.textContent = 'Offline rail map';
      }
      const previousId = localStorage.getItem('everyline.station');
      const previous = previousId && stations.find((station) => station.id === previousId);
      if (previous) select(previous);
    })
    .catch((error: unknown) => {
      status.dataset.error = 'true';
      status.textContent = 'Offline station data could not load';
      console.error(error);
    });
} catch (error) {
  status.dataset.error = 'true';
  status.textContent = 'Map rendering is unavailable on this device';
  console.error(error);
}

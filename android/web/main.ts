import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import { PMTiles, Protocol, type Source } from 'pmtiles';
import { LNVG, MODES, isBusMode } from '../../shared/lnvg.ts';
import { allOperators } from '../../src/operators.ts';
import { installRailTapers } from '../../src/rail-tapers.ts';
import type { Registry } from '../../src/registry.ts';
import { createStationIndexLoader } from '../../src/station-index.ts';
import { stationSearchKey } from '../../src/station-search.ts';
import { registerPillImages } from '../../src/stopmarks.ts';
import { buildStyle, RAIL_MAP_OPTIONS } from '../../src/style.ts';
import type { StationIndexEntry } from '../../shared/station-index.ts';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
declare const __BUNDLE_BASEMAP__: boolean;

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
let stations: StationIndexEntry[] = [];
let lineRefs = new Map<string, string>();
let marker: maplibregl.Marker | undefined;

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
        ? 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors (ODbL) · Natural Earth'
        : '© OpenStreetMap contributors (ODbL) · Natural Earth',
    }),
  );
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
    results.hidden = true;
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

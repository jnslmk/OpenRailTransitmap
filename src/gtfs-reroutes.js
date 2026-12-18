/* global document, fetch */
import ml from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import 'maplibre-gl/dist/maplibre-gl.css';
import { buildStyle } from '/src/style.ts';

ml.addProtocol('pmtiles', new Protocol().tile);
const byId = (id) => document.getElementById(id);
const style = buildStyle({ base: '/', hover: false });
delete style.sources.basemap;
delete style.sources['smooth-tapers'];
style.layers = style.layers.filter(
  (layer) => layer.id === 'background' || layer.id === 'city-labels',
);
style.layers.splice(1, 0, {
  id: 'track',
  type: 'line',
  source: 'rail',
  'source-layer': 'routes',
  filter: ['in', ['get', 'mode'], ['literal', ['regional', 'longdistance', 'suburban']]],
  paint: {
    'line-color': '#c5cfd5',
    'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.65, 10, 1.6],
  },
});
const map = new ml.Map({
  container: 'map',
  style,
  center: [10, 51],
  zoom: 4.7,
  attributionControl: false,
  renderWorldCopies: false,
});
map.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');
const ready = new Promise((resolve) =>
  map.on('style.load', () => {
    map.addSource('reroute', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });
    for (const halo of [true, false])
      map.addLayer({
        id: halo ? 'reroute-halo' : 'reroute-line',
        type: 'line',
        source: 'reroute',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': halo ? '#ffffff' : '#8a0059', 'line-width': halo ? 9 : 5 },
      });
    resolve();
  }),
);
function validPath(points) {
  return (
    Array.isArray(points) &&
    points.length >= 2 &&
    points.every(
      (p) =>
        Array.isArray(p) &&
        p.length === 2 &&
        p.every(Number.isFinite) &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 85.051129,
    )
  );
}
try {
  const response = await fetch('/gtfs-pilot-data/current.json');
  if (!response.ok) throw new Error('missing extract');
  const feed = await response.json();
  const complete = feed.geometry?.status === 'complete';
  const routes =
    complete && Array.isArray(feed.geometry?.reroutes)
      ? feed.geometry.reroutes.filter((r) => validPath(r.coordinates))
      : [];
  byId('snapshot').textContent = 'GTFS feed timestamp: ' + feed.observedAt;
  byId('message').textContent = !complete
    ? 'Reroute geometry not assessed: this extract lacks a complete supported feed.'
    : routes.length
      ? routes.length + ' provider-reported rerouted trip path(s) in this extract.'
      : 'No path met this viewer’s matching criteria. The map shows the rail network only.';
  await ready;
  const buttons = [];
  function choose(route, button) {
    for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
    map.getSource('reroute').setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: route.coordinates },
    });
    const bounds = new ml.LngLatBounds();
    route.coordinates.forEach((p) => bounds.extend(p));
    map.fitBounds(bounds, { padding: 45, maxZoom: 13, duration: 0 });
    byId('legend').hidden = false;
    byId('message').textContent =
      'Trip ' +
      route.tripId +
      ', service date ' +
      route.serviceDate +
      ', start ' +
      route.startTime +
      ' (local service time). Alert ' +
      route.alertId +
      '; shape ' +
      route.shapeId +
      ' from ' +
      route.geometrySource +
      '.';
  }
  for (const route of routes) {
    const button = document.createElement('button');
    button.textContent = 'Trip ' + route.tripId + ' | ' + route.serviceDate + ' ' + route.startTime;
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => choose(route, button);
    buttons.push(button);
    byId('list').append(button);
  }
  if (buttons.length) buttons[0].click();
} catch {
  byId('snapshot').textContent = 'Local feed extract unavailable.';
  byId('message').textContent = 'Create a local extract using the GTFS pilot instructions.';
}

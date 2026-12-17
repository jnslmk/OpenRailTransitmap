import maplibregl, { type Marker, type Map as RailMap, type GeoJSONSource } from 'maplibre-gl';
import type { LineRecord } from './main.ts';
import type { Position, TrainNotice } from '../shared/construction.ts';
import { FONT_BOLD } from './style.ts';

export interface Departure {
  train: TrainNotice;
  line: LineRecord;
}

export function impactText({ change }: TrainNotice) {
  switch (change.kind) {
    case 'cancelled':
      return 'Cancelled';
    case 'slower':
      return '+' + change.minutes + ' min';
    case 'rerouted':
      return 'Rerouted';
  }
}

export function impactDetail({ change }: TrainNotice) {
  switch (change.kind) {
    case 'cancelled':
      return 'This departure does not run on the marked section.';
    case 'slower':
      return 'Same route. Scheduled journey time increases by ' + change.minutes + ' minutes.';
    case 'rerouted':
      return [
        change.via ? 'Via ' + change.via + '.' : '',
        change.path
          ? 'Solid line shows the detour. Dashes show the usual route.'
          : 'Detour path unknown. Dashes show the usual route.',
        change.skipped?.length ? 'Skips ' + change.skipped.map((s) => s.name).join(', ') + '.' : '',
      ]
        .filter(Boolean)
        .join(' ');
  }
}

export function trace(train: TrainNotice, colour: string): GeoJSON.FeatureCollection {
  const { change, usual } = train;
  const features: GeoJSON.Feature[] = [];
  const stroke = (coordinates: Position[], kind: string) =>
    features.push({
      type: 'Feature',
      properties: { kind, colour },
      geometry: { type: 'LineString', coordinates },
    });
  stroke(usual, change.kind === 'slower' ? 'running' : 'usual');
  if (change.kind === 'rerouted') {
    if (change.path) stroke(change.path, 'running');
    for (const stop of change.skipped ?? [])
      features.push({
        type: 'Feature',
        properties: { kind: 'skipped', colour, name: stop.name + ' skipped' },
        geometry: { type: 'Point', coordinates: stop.at },
      });
  }
  return { type: 'FeatureCollection', features };
}

const source = 'construction-train';
function install(map: RailMap) {
  if (map.getSource(source)) return;
  map.addSource(source, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  for (const kind of ['usual', 'running']) {
    for (const halo of [true, false]) {
      map.addLayer(
        {
          id: source + '-' + kind + (halo ? '-halo' : ''),
          type: 'line',
          source,
          filter: ['==', ['get', 'kind'], kind],
          layout: { 'line-join': 'round' },
          paint: {
            'line-width': halo ? 10 : 6,
            'line-color': halo ? '#ffffff' : ['get', 'colour'],
            ...(kind === 'usual' && !halo
              ? { 'line-dasharray': [1.6, 1.2], 'line-opacity': 0.8 }
              : {}),
          },
        },
        'route-badges',
      );
    }
  }
  map.addLayer({
    id: source + '-stop',
    source,
    type: 'circle',
    filter: ['==', ['get', 'kind'], 'skipped'],
    paint: {
      'circle-radius': 9,
      'circle-color': '#fff',
      'circle-stroke-color': ['get', 'colour'],
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: source + '-cross',
    source,
    type: 'symbol',
    filter: ['==', ['get', 'kind'], 'skipped'],
    layout: {
      'text-field': '×',
      'text-font': FONT_BOLD,
      'text-size': 20,
      'text-allow-overlap': true,
    },
  });
  map.addLayer({
    id: source + '-name',
    source,
    type: 'symbol',
    filter: ['==', ['get', 'kind'], 'skipped'],
    layout: {
      'text-field': ['get', 'name'],
      'text-offset': [0, -1.8],
      'text-font': FONT_BOLD,
      'text-size': 14,
      'text-allow-overlap': true,
    },
    paint: { 'text-halo-color': 'white', 'text-halo-width': 2 },
  });
}

/** One transient selection. Remove every annotation when the inspector changes owner. */
export function drawConstruction(
  map: RailMap,
  departures: Departure[],
  chosen: Departure | null,
  choose: (d: Departure) => void,
  context: string,
) {
  install(map);
  const data = map.getSource(source) as GeoJSONSource;
  const markers: Marker[] = [];
  const bounds = new maplibregl.LngLatBounds();
  const shown = chosen ? [chosen] : departures;
  for (const { train } of shown) {
    for (const p of train.usual) bounds.extend(p);
    if (chosen && train.change.kind === 'rerouted')
      for (const p of train.change.path ?? []) bounds.extend(p);
  }
  if (chosen) data.setData(trace(chosen.train, chosen.line.colour));
  const fit = () => {
    map.resize();
    const camera = map.cameraForBounds(bounds, {
      padding: Math.min(
        80,
        map.getContainer().clientHeight / 4,
        map.getContainer().clientWidth / 4,
      ),
      maxZoom: 14,
    });
    if (camera) map.jumpTo(camera);
  };
  fit();
  // Browser resizing and the responsive inspector can change the viewport after initial paint.
  // Stop following once the rider takes control of the camera.
  const resize = new ResizeObserver(fit);
  resize.observe(map.getContainer());
  const onMove = (event: { originalEvent?: unknown }) => {
    if (event.originalEvent) resize.disconnect();
  };
  map.on('movestart', onMove);
  // The list remains complete on small screens and dense corridors.
  const count = Math.min(shown.length, map.getContainer().clientWidth < 540 ? 2 : 4);
  shown.slice(0, count).forEach((d, i) => {
    const { line, train } = d;
    const coords =
      chosen && train.change.kind === 'rerouted' && train.change.path
        ? train.change.path
        : train.usual;
    const at = coords[Math.round(((coords.length - 1) * (i + 1)) / (count + 1))];
    const label = document.createElement('button');
    label.className = 'construction-tag';
    label.style.setProperty('--route', line.colour);
    label.textContent = line.ref + ' ' + train.departure + '  ' + impactText(train);
    const stamp = document.createElement('small');
    stamp.textContent = context;
    label.append(stamp);
    label.onclick = (e) => {
      e.stopPropagation();
      choose(d);
    };
    const below = chosen ? at[1] < bounds.getCenter().lat : i % 2 === 1;
    const anchor = below ? 'top' : 'bottom';
    markers.push(
      new maplibregl.Marker({ element: label, anchor, offset: [0, below ? 30 : -30] })
        .setLngLat(at)
        .addTo(map),
    );
  });
  return () => {
    resize.disconnect();
    map.off('movestart', onMove);
    data.setData({ type: 'FeatureCollection', features: [] });
    markers.forEach((m) => m.remove());
  };
}

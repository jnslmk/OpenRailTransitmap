import maplibregl, { type Marker, type Map as RailMap, type GeoJSONSource } from 'maplibre-gl';
import type { LineRecord } from './registry.ts';
import { inspectorPadding } from './rail.ts';
import type { Position, TrainNotice } from '../shared/construction.ts';
import type { Diversion } from './service-plans.ts';
import { FONT_BOLD, cityLabelFilter } from './style.ts';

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
      return change.via ? 'Via ' + change.via : 'Rerouted';
    case 'bus':
      return 'Replacement bus';
  }
}

export function impactDetail({ change, inferred, endpoints }: TrainNotice) {
  if (inferred && change.kind === 'rerouted')
    return (
      (endpoints?.join(' → ') ?? '') +
      '. Scheduled via ' +
      change.via +
      '. The connection to this closure is inferred. Extra time unknown.'
    );
  switch (change.kind) {
    case 'cancelled':
      return 'This departure does not run on the marked section.';
    case 'slower':
      return 'Same route. Scheduled journey time increases by ' + change.minutes + ' minutes.';
    case 'bus':
      return change.path ? 'Dotted line shows the replacement bus.' : 'Bus route unknown.';
    case 'rerouted':
      return [
        change.via ? 'Rerouted via ' + change.via + '.' : 'Rerouted.',
        change.path ? '' : 'Detour path unknown.',
        change.skipped?.length ? 'Skips ' + change.skipped.map((s) => s.name).join(', ') + '.' : '',
        'Extra time unknown.',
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
  if (change.kind === 'bus' && change.path) stroke(change.path, 'bus');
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
  for (const kind of ['usual', 'running', 'bus']) {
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
            'line-color': halo ? '#ffffff' : kind === 'usual' ? '#626973' : ['get', 'colour'],
            ...(kind === 'bus' && !halo ? { 'line-dasharray': [0.6, 1] } : {}),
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
      'circle-stroke-color': '#ae2828',
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: source + '-cross',
    source,
    type: 'symbol',
    paint: { 'text-color': '#ae2828' },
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
  diversion?: Diversion,
  closureId?: string,
) {
  install(map);
  const data = map.getSource(source) as GeoJSONSource;
  const markers: Marker[] = [];
  const bounds = new maplibregl.LngLatBounds();
  const shown = chosen ? [chosen] : diversion ? [] : departures;
  const highlight = closureId && (diversion || chosen?.train.inferred);
  if (highlight) {
    // The usual route's white halo would otherwise obscure the selected work.
    for (const stripe of [false, true]) {
      map.addLayer(
        {
          id: source + (stripe ? '-work-stripe' : '-work-base'),
          type: 'line',
          source: 'rail',
          'source-layer': 'closures',
          filter: ['==', ['get', 'id'], closureId],
          paint: {
            'line-width': 6,
            'line-color': stripe ? '#ffd34a' : '#25282a',
            ...(stripe ? { 'line-dasharray': [1.25, 1] } : {}),
          },
        },
        'route-badges',
      );
    }
  }
  if (diversion && !chosen) {
    map.setFilter('city-labels', [
      'all',
      cityLabelFilter,
      ['!', ['in', ['get', 'name'], ['literal', diversion.stops.map((s) => s.name)]]],
    ]);
    const { usual, diverted, colour, stops } = diversion;
    for (const p of [...usual, ...diverted]) bounds.extend(p);
    data.setData({
      type: 'FeatureCollection',
      features: [usual, diverted].map((coordinates, i) => ({
        type: 'Feature',
        properties: { kind: i ? 'running' : 'usual', colour },
        geometry: { type: 'LineString', coordinates },
      })),
    });
    stops.forEach(({ name, at }, i) => {
      const label = document.createElement('span');
      label.className = 'diversion-city';
      label.textContent = name;
      const end = i === 0 || i === stops.length - 1;
      markers.push(
        new maplibregl.Marker({
          element: label,
          anchor: end ? 'bottom' : 'top',
          offset: [0, end ? -8 : i === 1 ? 10 : 24],
        })
          .setLngLat(at)
          .addTo(map),
      );
    });
  }
  for (const { train } of shown) {
    for (const p of train.usual) bounds.extend(p);
    if (chosen && (train.change.kind === 'rerouted' || train.change.kind === 'bus'))
      for (const p of train.change.path ?? []) bounds.extend(p);
  }
  if (chosen) data.setData(trace(chosen.train, chosen.line.colour));
  const fit = () => {
    map.resize();
    const container = map.getContainer();
    const gap = Math.min(
      diversion ? 58 : 80,
      container.clientHeight / 4,
      container.clientWidth / 4,
    );
    const camera = map.cameraForBounds(bounds, {
      padding: inspectorPadding(container, gap),
      maxZoom: 14,
    });
    if (camera) map.jumpTo(camera);
  };
  fit();
  // Browser resizing and the responsive inspector can change the viewport after initial paint.
  // Stop following once the rider takes control of the camera.
  const resize = new ResizeObserver(fit);
  resize.observe(map.getContainer());
  const tools = document.querySelector('.map-tools');
  if (tools) resize.observe(tools);
  const onMove = (event: { originalEvent?: unknown }) => {
    if (event.originalEvent) resize.disconnect();
  };
  map.on('movestart', onMove);
  // The list remains complete on small screens and dense corridors.
  const count = Math.min(shown.length, map.getContainer().clientWidth < 540 ? 2 : 4);
  shown.slice(0, count).forEach((d, i) => {
    const { line, train } = d;
    const coords =
      chosen &&
      (train.change.kind === 'rerouted' || train.change.kind === 'bus') &&
      train.change.path
        ? train.change.path
        : train.usual;
    // GTFS shapes can have hundreds of points at a bend and few on a straight.
    // Anchor the wide label near the visible centre instead of the median vertex.
    const centre = bounds.getCenter();
    const distance = ([x, y]: Position) => Math.hypot(x - centre.lng, y - centre.lat);
    const at =
      chosen && train.inferred
        ? coords.reduce((best, p) => (distance(p) < distance(best) ? p : best))
        : coords[Math.round(((coords.length - 1) * (i + 1)) / (count + 1))];
    const label = document.createElement('button');
    label.className = 'construction-tag';
    label.classList.toggle('bus-impact', train.change.kind === 'bus');
    label.style.setProperty('--route', line.colour);
    label.textContent =
      line.ref +
      ' ' +
      train.departure +
      '  ' +
      (train.inferred ? 'Scheduled path' : impactText(train));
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
    if (highlight) {
      map.removeLayer(source + '-work-stripe');
      map.removeLayer(source + '-work-base');
    }
    if (diversion && !chosen) {
      map.setFilter('city-labels', cityLabelFilter);
    }
    resize.disconnect();
    map.off('movestart', onMove);
    data.setData({ type: 'FeatureCollection', features: [] });
    markers.forEach((m) => m.remove());
  };
}

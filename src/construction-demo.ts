// Development only. No trip or path below is operational information.
import { parseClosure } from './closures.ts';
import type { TrainNotice, Position } from '../shared/construction.ts';
const usual: Position[] = [
  [9.451, 52.422],
  [9.475, 52.418],
  [9.508, 52.409],
  [9.542, 52.401],
  [9.57, 52.395],
  [9.59445, 52.3917],
  [9.63, 52.392],
  [9.67, 52.395],
  [9.71, 52.396],
  [9.741, 52.389],
  [9.741, 52.377],
];
const path: Position[] = [
  usual[0],
  [9.431, 52.407],
  [9.409, 52.39],
  [9.38909, 52.37969],
  [9.439, 52.336],
  [9.514, 52.319],
  [9.575, 52.315],
  [9.656, 52.342],
  [9.72364, 52.35262],
  [9.756, 52.36],
  usual.at(-1)!,
];
const source = 'Fictional train notice. Illustrative route only.';
const notices: TrainNotice[] = [
  {
    line: 'regional|gvh;nrw-tarif;vrb;westfalentarif|re60',
    departure: '08:06',
    change: { kind: 'slower', minutes: 8 },
    source,
    usual,
  },
  {
    line: 'suburban|großraum-verkehr hannover;nrw-tarif;westfalentarif|s1',
    departure: '08:12',
    change: { kind: 'rerouted', path, skipped: [{ name: 'Seelze', at: usual[5] }], via: 'Linden' },
    source,
    usual,
  },
  {
    line: 'regional|gvh;nrw-tarif;vrb;westfalentarif|re70',
    departure: '08:22',
    change: { kind: 'cancelled' },
    source,
    usual,
  },
];
export const demoRecord = parseClosure(
  {
    id: 'demo',
    section: 'Example only — Wunstorf to Hannover Hbf',
    day: '2026-12-17',
    begin: '2026-12-17',
    end: '2026-12-17',
    hours: '08:00–12:00',
    effect: 'single-track',
    notices: JSON.stringify(notices),
    serviceIds: JSON.stringify([
      'regional|niedersachsentarif;gvh;vbn|re1',
      ...notices.map((n) => n.line),
    ]),
  },
  false,
);

// Supply the missing work-zone geometry only while the fictional inspector is open.
export function addDemoWorks(map: import('maplibre-gl').Map) {
  const id = 'demo-works';
  map.addSource(id, {
    type: 'geojson',
    data: {
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: usual.slice(0, 6) },
    },
  });
  for (const striped of [false, true]) {
    map.addLayer(
      {
        id: id + String(striped),
        source: id,
        type: 'line',
        paint: {
          'line-width': 5,
          'line-offset': -13,
          'line-color': striped ? '#ffd34a' : '#25282a',
          ...(striped ? { 'line-dasharray': [1.6, 1.2] } : {}),
        },
      },
      'route-badges',
    );
  }
  return () => {
    map.removeLayer(id + 'true');
    map.removeLayer(id + 'false');
    map.removeSource(id);
  };
}

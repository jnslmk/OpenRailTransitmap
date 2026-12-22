// Development only. No trip or path below is operational information.
import { addDays } from './timetable.ts';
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
const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const notices: TrainNotice[] = [
  {
    line: 'regional|gvh;nrw-tarif;vrb;westfalentarif|re60',
    departure: '08:06',
    calls: [
      { name: 'Wunstorf', time: '08:06', extra: 0, live: 0 },
      { name: 'Seelze', time: '08:18', extra: 4, live: 2 },
      { name: 'Hannover Hbf', time: '08:32', extra: 8 },
    ],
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
  {
    line: 'suburban|großraum-verkehr hannover;nrw-tarif;westfalentarif|s1',
    departure: '08:42',
    change: {
      kind: 'bus',
      path: [usual[0], [9.49, 52.44], [9.56, 52.43], [9.61, 52.42], [9.68, 52.415], usual.at(-1)!],
    },
    source,
    usual,
  },
];
for (const train of notices) train.endpoints = ['Wunstorf', 'Hannover Hbf'];
export const demoRecord = parseClosure(
  {
    id: 'demo',
    section: 'Wunstorf → Hannover Hbf · Fictional example',
    day,
    begin: day,
    end: addDays(day, 7),
    futureHours: JSON.stringify(
      Array.from({ length: 7 }, (_, i) => [
        addDays(day, i + 1),
        i === 0 ? '22:00–05:00' : '09:00–16:00',
      ]),
    ),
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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Disruption } from '../shared/disruptions.ts';
import { MODE_SPECS } from '../shared/lnvg.ts';
import { disruptionFeatures, matchAffectedLines, type AffectedLine } from './disruptions.ts';

test('matchAffectedLines selects heavy-rail lines along a disrupted section and ignores trams', () => {
  const byId = new Map<string, AffectedLine>([
    ['re2', { id: 're2', ref: 'RE 2', colour: '#0062a3', mode: 'regional' }],
    ['ice25', { id: 'ice25', ref: 'ICE 25', colour: '#c4122f', mode: 'longdistance' }],
    ['tram1', { id: 'tram1', ref: '1', colour: '#008c45', mode: 'tram' }],
    ['s1', { id: 's1', ref: 'S 1', colour: '#662483', mode: 'suburban' }],
  ]);
  const stations = [
    { at: [9.7417, 52.3767] as [number, number], lines: ['ice25', 're2', 'tram1', 's1'] },
    { at: [9.9765, 52.3712] as [number, number], lines: ['re2', 'ice25'] },
    { at: [10.5, 52.2] as [number, number], lines: ['s1'] },
  ];
  const disruption: Disruption = {
    id: 'D1',
    cause: 'Störung am Fahrweg',
    subcause: '',
    text: '',
    effects: [{ effect: 'cancelled', modes: ['regional'] }],
    severe: true,
    begin: '2026-12-23T18:00:00',
    end: '2026-12-23T20:00:00',
    section: 'Hannover Hbf – Lehrte',
    lines: [1730],
    geometry: [
      {
        type: 'LineString',
        coordinates: [
          [9.7417, 52.3767],
          [9.9765, 52.3712],
        ],
      },
    ],
  };

  const matched = matchAffectedLines(disruption, stations, byId);
  assert.deepEqual(
    matched.map((l) => l.ref),
    ['ICE 25', 'RE 2'],
  );

  const [section] = disruption.geometry;
  const withMarkers: Disruption = {
    ...disruption,
    geometry: [
      section,
      { type: 'Point', coordinates: stations[2].at },
      { type: 'Point', coordinates: [11, 51] },
    ],
  };
  const minZooms = (lineShown: (line: AffectedLine) => boolean) =>
    disruptionFeatures([withMarkers], stations, byId, lineShown).features.map(
      (feature) => feature.properties?.minZoom,
    );
  assert.deepEqual(
    minZooms(() => true),
    [MODE_SPECS.regional.minzoom, MODE_SPECS.suburban.minzoom],
  );
  assert.deepEqual(
    minZooms((line) => line.mode === 'suburban'),
    [MODE_SPECS.suburban.minzoom],
  );
  assert.deepEqual(
    minZooms((line) => line.mode === 'longdistance'),
    [],
  );
});

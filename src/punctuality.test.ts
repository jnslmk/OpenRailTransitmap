import { test } from 'node:test';
import assert from 'node:assert/strict';
import departureSamples from '../data/punctuality-samples.json' with { type: 'json' };
import {
  bands,
  lineDepartureSample,
  lineScore,
  stationScoreName,
  type LineScore,
  type PunctualityFile,
  withSampled,
} from './punctuality.ts';

const sample = { onTime: 0.8, median: 2, p90: 8, n: 30000 };
const line: LineScore = {
  aggregate: { ...sample, cancelRate: 0.6667 },
  hist: [3000, 5000, 1000, 1000],
  stations: { 'Hannover Hbf': sample },
};

test('bundled short samples are available to the inspector without becoming reliability scores', () => {
  const recorded: PunctualityFile = {
    generated: '2026-12-16',
    source: 'test',
    attribution: 'test',
    window: { from: '2025-12', to: '2026-11', months: 12 },
    bucketEdges: [0, 1, 6, 16],
    onTimeThresholdMin: 6,
    lines: { 'suburban|gvh|s21': line },
  };
  assert.equal(Object.keys(departureSamples).length, 17);
  assert.equal(lineDepartureSample('coach|flixbus|144')?.scheduled, 135);
  assert.equal(lineDepartureSample('tram|gvh|12')?.onTime, 99);
  for (const id of Object.keys(departureSamples)) assert.equal(lineScore(recorded, id), null);
  assert.equal(lineDepartureSample('tram|gvh|16'), null);
  assert.equal(lineScore(recorded, 'suburban|gvh|s21'), line);
});

test('bands use all scheduled departures, including the exact number cancelled', () => {
  const shares = bands(line, [0, 1, 6, 16], 6);
  assert.equal(shares.at(-1)?.share, 20000 / 30000);
  assert.equal(
    shares.reduce((sum, band) => sum + band.share, 0),
    1,
  );
  assert.equal(shares[0].share + shares[1].share, 8000 / 30000);
});

test('match a station by its exact name or an unambiguous Hbf variant', () => {
  assert.equal(stationScoreName(line, 'Hannover Hauptbahnhof'), 'Hannover Hbf');
  assert.equal(stationScoreName(line, 'Hannover'), undefined);
  const ambiguous = { ...line, stations: { ...line.stations, 'Hannover Hauptbahnhof': sample } };
  assert.equal(stationScoreName(ambiguous, 'HANNOVER HBF'), undefined);
  assert.equal(stationScoreName(ambiguous, 'Hannover Hbf'), 'Hannover Hbf');
});

test('lineScore falls back across network-stripped longdistance keys', () => {
  const file: PunctualityFile = {
    generated: '2026-07-01',
    source: 'db',
    attribution: 'db',
    window: { from: '2026-06', to: '2026-07', months: 1 },
    onTimeThresholdMin: 6,
    bucketEdges: [0, 1, 6, 16],
    lines: {
      'longdistance|db intercityexpress|ice 12': line,
      'regional|gvh|re 1': line,
    },
  };
  assert.equal(lineScore(file, 'longdistance||ice 12'), line);
  assert.equal(lineScore(file, 'longdistance||ice12'), line);
  assert.equal(lineScore(file, 'regional|gvh|re 1'), line);
  assert.equal(lineScore(file, 'regional||re 1'), null);
});

test('station sub-names fall back to their parent and city prefixes require uniqueness', () => {
  const score = {
    ...line,
    stations: { 'Frankfurt (Main) Hbf': sample, 'Berlin Ostkreuz': sample },
  };
  for (const suffix of [
    'Südseite',
    'Nordseite',
    'Westseite',
    'Ostseite',
    '(tief)',
    '(oben)',
    '(S-Bahn)',
    'Gleis 3',
  ]) {
    assert.equal(
      stationScoreName(score, `Frankfurt (Main) Hauptbahnhof ${suffix}`),
      'Frankfurt (Main) Hbf',
    );
  }
  assert.equal(stationScoreName(score, 'Ostkreuz'), 'Berlin Ostkreuz');
  assert.equal(
    stationScoreName(
      { ...score, stations: { ...score.stations, 'Andere Ostkreuz': sample } },
      'Ostkreuz',
    ),
    undefined,
  );
  assert.equal(
    stationScoreName({ ...score, stations: { 'Berlin Neustadt': sample } }, 'Neustadt'),
    undefined,
  );
});

test('sampled estimates only fill lines the record does not score', () => {
  const file = (lines: PunctualityFile['lines'], threshold = 6): PunctualityFile => ({
    generated: '',
    source: '',
    attribution: '',
    window: { from: '2025-12', to: '2026-11', months: 12 },
    onTimeThresholdMin: threshold,
    bucketEdges: [0, 1],
    lines,
  });
  const score = (n: number) => ({
    aggregate: { onTime: 1, median: 0, p90: 1, n, cancelRate: 0 },
    hist: [n, 0],
    stations: {},
  });
  const recorded = file({ a: score(1) });
  const merged = withSampled(recorded, file({ a: score(2), b: score(3) }));
  assert.equal(merged.lines.a, recorded.lines.a);
  assert.equal(merged.lines.b.aggregate.n, 3);
  assert.deepEqual(merged.lines.b.sampled, recorded.window);
  assert.equal(withSampled(recorded, null), recorded);
  assert.equal(withSampled(recorded, file({ b: score(3) }, 5)), recorded);
});

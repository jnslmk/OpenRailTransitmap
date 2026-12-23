import { test } from 'node:test';
import assert from 'node:assert/strict';
import departureSamples from '../data/punctuality-samples.json' with { type: 'json' };
import {
  bands,
  formatOnTimePercent,
  isScoreMissing,
  lineDepartureSample,
  lineScore,
  loadLongDistanceScores,
  loadPunctuality,
  loadScores,
  punctualityColour,
  routeOrder,
  stationScoreName,
  type LineScore,
  type PunctualityFile,
  withSampled,
} from './punctuality.ts';
import { lineFile } from '../shared/line-file.ts';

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
  assert.ok(Object.keys(departureSamples).length > 100);
  assert.equal(lineDepartureSample('tram|gvh|12')?.onTime, 99);
  for (const id of Object.keys(departureSamples)) {
    const entry = lineDepartureSample(id)!;
    assert.equal(lineScore(recorded, id), null);
    assert.ok(entry.predicted > 0, id);
    assert.ok(entry.onTime >= 0 && entry.onTime <= entry.predicted, id);
    assert.ok(entry.median >= 0 && entry.median <= entry.p90, id);
    if (entry.source === 'flixbus') {
      assert.ok(entry.predicted >= 10, id);
      assert.ok((entry.scheduled ?? 0) >= entry.predicted, id);
    }
  }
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

test('formatOnTimePercent never displays 100% when late departures exist', () => {
  assert.equal(formatOnTimePercent(1), 100);
  assert.equal(formatOnTimePercent(0.999), 99);
  assert.equal(formatOnTimePercent(0.995), 99);
  assert.equal(formatOnTimePercent(0.989), 99);
  assert.equal(formatOnTimePercent(0.984), 98);
  assert.equal(formatOnTimePercent(0), 0);
});

test('punctualityColour stays within WCAG 1.4.11 lightness bounds across the ramp', () => {
  assert.equal(punctualityColour(1), 'hsl(120 72% 33%)');
  assert.equal(punctualityColour(0.75), 'hsl(60 72% 32%)');
  assert.equal(punctualityColour(0.5), 'hsl(0 72% 33%)');
});

test('routeOrder chains stations geographically from the named terminus and falls back alphabetically', () => {
  const multi: LineScore = {
    aggregate: { ...sample, cancelRate: 0 },
    hist: [100, 0, 0, 0],
    stations: {
      Radeklint: sample,
      Ackerstraße: sample,
      'Helmstedter Straße': sample,
      Rathaus: sample,
    },
  };
  const stops = [
    { name: 'Helmstedter Straße', at: [10.55, 52.25] as [number, number] },
    { name: 'Ackerstraße', at: [10.54, 52.255] as [number, number] },
    { name: 'Rathaus', at: [10.525, 52.264] as [number, number] },
    { name: 'Radeklint', at: [10.515, 52.266] as [number, number] },
  ];
  assert.deepEqual(
    routeOrder(multi, stops, 'Helmstedter Straße – Radeklint').map(([n]) => n),
    ['Helmstedter Straße', 'Ackerstraße', 'Rathaus', 'Radeklint'],
  );
  assert.deepEqual(
    routeOrder(multi, [], 'Helmstedter Straße – Radeklint').map(([n]) => n),
    ['Ackerstraße', 'Helmstedter Straße', 'Radeklint', 'Rathaus'],
  );
});

test('scores are loaded line by line, once, and a failure can be retried', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const re1 = 'regional|gvh|re 1';
  const ice = 'longdistance||ice 12';
  const index = {
    generated: '2026-12-16',
    source: 'test',
    attribution: 'test',
    window: { from: '2025-12', to: '2026-11', months: 12 },
    bucketEdges: [0, 6],
    onTimeThresholdMin: 6,
    counts: { [re1]: 5, 'longdistance|db|ice 12': 1, [ice]: 9 },
  };
  let down = true;
  const asked: string[] = [];
  globalThis.fetch = ((url: string) => {
    asked.push(url);
    const body: unknown = {
      '/punctuality/index.json': index,
      [`/punctuality/${lineFile(re1)}`]: down ? undefined : { line: re1, score: line },
      '/punctuality/longdistance.json': { 'longdistance|db|ice 12': line, [ice]: line },
    }[url];
    return Promise.resolve(new Response(JSON.stringify(body), { status: body ? 200 : 404 }));
  }) as typeof fetch;

  const file = (await loadPunctuality('/', true))!;
  assert.equal(lineScore(file, re1), null);
  assert.ok(isScoreMissing(file, re1));
  assert.ok(!isScoreMissing(file, 'tram|gvh|16'), 'an unscored line is not a missing score');

  await loadScores('/', file, [re1, 'tram|gvh|16']);
  assert.ok(isScoreMissing(file, re1), 'a failed request leaves the score missing');
  down = false;
  await Promise.all([loadScores('/', file, [re1]), loadScores('/', file, [re1])]);
  assert.deepEqual(lineScore(file, re1), line);
  await loadScores('/', file, [re1]);
  assert.equal(asked.length, 3, 'one failure, one shared request, none for what is there');

  await loadLongDistanceScores('/', file);
  assert.ok(!isScoreMissing(file, ice));
  await loadLongDistanceScores('/', file);
  assert.equal(asked.length, 4);
});

/**
 * The punctuality pipeline turns DB's delay feed into a number the map
 * publishes as fact, so the two places it can silently lie are what is tested
 * here: the join (a row attributed to the wrong S1 puts another city's delays
 * on a line, or a long-distance ride's stops get pinned to the wrong IC) and
 * the counters (a cancellation folded in as "late", an early departure
 * netting off a real one).
 *
 * The feed values below - the `train_type` spellings especially - are real
 * ones sampled from data-2026-07.parquet.
 *
 * Run with `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import {
  normaliseRef,
  rowRef,
  buildIndex,
  buildLongDistanceIndex,
  departureDelayMin,
  Aggregator,
  ON_TIME_THRESHOLD_MIN,
  BUCKET_EDGES,
  bucketOf,
  quantile,
  timeOfDayBand,
  berlinDayOfWeek,
} from './punctuality.ts';

// ---------------------------------------------------------------------------
// Refs
// ---------------------------------------------------------------------------

test('normalises a ref the same way the app does', () => {
  assert.equal(normaliseRef('RB 45'), 'rb45');
  assert.equal(normaliseRef('RB44'), 'rb44');
  assert.equal(normaliseRef('S 1 (Nord)'), 's1');
});

test('takes a prefixed line_number as the ref', () => {
  assert.equal(rowRef('S3', 'S'), 's3');
  assert.equal(rowRef('RB55', 'BRB'), 'rb55');
  assert.equal(rowRef('RE9', 'ARV'), 're9');
  // train_type is mostly an operator abbreviation and must not override a
  // line_number that already names the line.
  assert.equal(rowRef('S28', 'R'), 's28');
  assert.equal(rowRef('S46', 'Bus'), 's46');
});

test('borrows a mode prefix for a bare line_number, but only a real one', () => {
  assert.equal(rowRef('6', 'S'), 's6');
  assert.equal(rowRef('58', 'RB'), 'rb58');
  // An operator abbreviation says nothing about which of S6/RE6/RB6 this is.
  assert.equal(rowRef('6', 'AVG'), '');
  assert.equal(rowRef('6', ''), '');
});

test('gives up on a row that names no line', () => {
  // Long-distance: ICE rows carry a train number only.
  assert.equal(rowRef(null, 'ICE'), '');
  assert.equal(rowRef('', 'RE'), '');
});

// ---------------------------------------------------------------------------
// The join
// ---------------------------------------------------------------------------

const STATIONS = {
  'suburban|s-bahn hannover|s1': ['Hannover Hbf', 'Wunstorf', 'Haste'],
  'suburban|s-bahn berlin|s1': ['Berlin Friedrichstraße', 'Berlin Hbf', 'Potsdam Hbf'],
  'regional|vrb|re1': ['Braunschweig Hbf', 'Hannover Hbf'],
  'tram|vrb|1': ['Braunschweig Rathaus', 'Hannover Hbf'],
};
const MODES: Record<string, string> = {
  'suburban|s-bahn hannover|s1': 'suburban',
  'suburban|s-bahn berlin|s1': 'suburban',
  'regional|vrb|re1': 'regional',
  'tram|vrb|1': 'tram',
};
const REFS: Record<string, string> = {
  'suburban|s-bahn hannover|s1': 'S1',
  'suburban|s-bahn berlin|s1': 'S1',
  'regional|vrb|re1': 'RE1',
  'tram|vrb|1': '1',
};
const index = () =>
  buildIndex(
    STATIONS,
    (id) => MODES[id],
    (id) => REFS[id],
  );

test('the station name is what separates two lines sharing a ref', () => {
  const ix = index();
  assert.equal(ix.match('s1', 'Hannover Hbf'), 'suburban|s-bahn hannover|s1');
  assert.equal(ix.match('s1', 'Potsdam Hbf'), 'suburban|s-bahn berlin|s1');
});

test('matches the feed spelling of a station, not just the OSM one', () => {
  const ix = index();
  assert.equal(ix.match('s1', 'Hannover Hauptbahnhof'), 'suburban|s-bahn hannover|s1');
});

test('declines a station the ref does not call at', () => {
  const ix = index();
  assert.equal(ix.match('s1', 'Braunschweig Hbf'), null);
  assert.equal(ix.match('re1', 'Wunstorf'), null);
});

test('declines a ref no line carries', () => {
  assert.equal(index().match('rb99', 'Hannover Hbf'), null);
});

test('drops a row two lines could equally claim rather than guessing', () => {
  const ambiguous = buildIndex(
    { a: ['Hannover Hbf'], b: ['Hannover Hbf'] },
    () => 'regional',
    () => 'RE1',
  );
  assert.equal(ambiguous.match('re1', 'Hannover Hbf'), null);
  assert.equal(ambiguous.stats.ambiguous, 1);
});

test('scores only the modes whose refs can be joined', () => {
  // Tram 1 calls at Hannover Hbf too, but a bare "1" against an
  // operator-abbreviated train_type is not attributable - see SCORED_MODES.
  assert.equal(index().match('1', 'Hannover Hbf'), null);
});

test('memoises without changing the answer', () => {
  const ix = index();
  const first = ix.match('s1', 'Hannover Hbf');
  assert.equal(ix.match('s1', 'Hannover Hbf'), first);
  assert.equal(ix.stats.hits, 2);
});

// ---------------------------------------------------------------------------
// The long-distance join: whole-ride itinerary matching
// ---------------------------------------------------------------------------

// Real corridors, trimmed to what each test needs. IC 87 and the stop
// spellings are the Gäubahn (Stuttgart - Tuttlingen); EC 80/EC 81 are two of
// the 16 real long-distance entries in data/line-stations.json whose OSM
// route relation stops at the Austrian border, leaving them with the exact
// same three-station remainder - a genuine, not a fabricated, ambiguity.
const LD_STATIONS = {
  'longdistance|db intercity|ic 87': [
    'Böblingen',
    'Horb',
    'Rottweil',
    'Singen (Hohentwiel)',
    'Stuttgart Hauptbahnhof',
    'Tuttlingen',
  ],
  'longdistance|db intercityexpress|ice 49': [
    'Hamburg Hauptbahnhof',
    'Berlin Hauptbahnhof',
    'Leipzig Hauptbahnhof',
    'München Hauptbahnhof',
  ],
  'longdistance|db intercity;eurocity;öbb|ec 80': [
    'München Hauptbahnhof',
    'München Ost',
    'Rosenheim',
  ],
  'longdistance|db intercity;eurocity;öbb|ec 81': [
    'München Hauptbahnhof',
    'München Ost',
    'Rosenheim',
  ],
  'suburban|s-bahn nowhere|s9': ['Foo Hauptbahnhof', 'Bar Hauptbahnhof'],
};
const LD_MODES: Record<string, string> = {
  'longdistance|db intercity|ic 87': 'longdistance',
  'longdistance|db intercityexpress|ice 49': 'longdistance',
  'longdistance|db intercity;eurocity;öbb|ec 80': 'longdistance',
  'longdistance|db intercity;eurocity;öbb|ec 81': 'longdistance',
  'suburban|s-bahn nowhere|s9': 'suburban',
};
const ldIndex = () => buildLongDistanceIndex(LD_STATIONS, (id) => LD_MODES[id]);

test('attributes a ride to the one line whose stations cover every stop it made', () => {
  const ix = ldIndex();
  assert.equal(
    ix.match([
      'Böblingen',
      'Horb',
      'Rottweil',
      'Singen (Hohentwiel)',
      'Stuttgart Hauptbahnhof',
      'Tuttlingen',
    ]),
    'longdistance|db intercity|ic 87',
  );
});

test("a partial ride - fewer stops than the line has - still attributes, in the feed's own spelling", () => {
  const ix = ldIndex();
  // A train that this month only ever ran Hamburg - Berlin - Leipzig, never
  // reaching ICE 49's fourth stop, and named with the feed's "Hbf" rather
  // than the OSM "Hauptbahnhof" the line list was built from.
  assert.equal(
    ix.match(['Hamburg Hbf', 'Berlin Hbf', 'Leipzig Hbf']),
    'longdistance|db intercityexpress|ice 49',
  );
});

test('a stop the winning line does not serve at all sinks the whole ride', () => {
  const ix = ldIndex();
  // Gäufelden is a real Gäubahn stop but not one on IC 87's list - the ride
  // is dropped rather than attributed on the three stops that do match.
  assert.equal(ix.match(['Stuttgart Hauptbahnhof', 'Böblingen', 'Horb', 'Gäufelden']), null);
  assert.equal(ix.stats.unmatched, 1);
});

test('drops a ride two lines could equally claim rather than guessing', () => {
  const ix = ldIndex();
  assert.equal(ix.match(['München Hauptbahnhof', 'München Ost', 'Rosenheim']), null);
  assert.equal(ix.stats.ambiguous, 1);
});

test('never attributes to a line outside the longdistance mode', () => {
  const ix = ldIndex();
  // These two stations are the S9's whole route - a real match if the S9
  // were wrongly in the candidate pool, but it is filed under 'suburban'.
  assert.equal(ix.match(['Foo Hauptbahnhof', 'Bar Hauptbahnhof']), null);
  assert.equal(ix.stats.unmatched, 1);
});

test('a single-station ride cannot discriminate between lines, so it is not attributed', () => {
  const ix = ldIndex();
  assert.equal(ix.match(['Stuttgart Hauptbahnhof']), null);
  assert.equal(ix.stats.tooSmall, 1);
});

test("a ride touching no long-distance line's stations matches nothing", () => {
  const ix = ldIndex();
  assert.equal(ix.match(['Nowhereville', 'Somewhere Else']), null);
  assert.equal(ix.stats.unmatched, 1);
});

test('repeated stops in a ride do not inflate or change the answer', () => {
  const ix = ldIndex();
  // A ride's rows accumulate the same stop across many calendar days, so the
  // input is rarely a clean set - match() must not assume it already is one.
  assert.equal(
    ix.match(['Böblingen', 'Böblingen', 'Horb', 'Horb', 'Rottweil']),
    'longdistance|db intercity|ic 87',
  );
});

// ---------------------------------------------------------------------------
// Delay
// ---------------------------------------------------------------------------

const at = (iso: string) => new Date(iso);

test('reads the delay off the two departure timestamps', () => {
  assert.equal(departureDelayMin(at('2026-07-01T08:00:00Z'), at('2026-07-01T08:21:00Z')), 21);
});

test('no re-announced time means it left as planned', () => {
  assert.equal(departureDelayMin(at('2026-07-01T08:00:00Z'), null), 0);
});

test('a stop with no planned departure is not a departure', () => {
  // The last stop of a run: an arrival, and nothing to be punctual about.
  assert.equal(departureDelayMin(null, at('2026-07-01T08:00:00Z')), null);
});

test('an early departure is zero, never a credit against a late one', () => {
  assert.equal(departureDelayMin(at('2026-07-01T08:00:00Z'), at('2026-07-01T07:58:00Z')), 0);
});

test('discards a delay too large to be a train', () => {
  assert.equal(departureDelayMin(at('2026-07-01T08:00:00Z'), at('2026-07-03T08:00:00Z')), null);
});

// ---------------------------------------------------------------------------
// Counters and percentiles
// ---------------------------------------------------------------------------

test('buckets a delay by the minute where the mass is, coarsely in the tail', () => {
  assert.equal(bucketOf(0), 0);
  assert.equal(bucketOf(5), 5);
  assert.equal(bucketOf(20), 20);
  assert.equal(bucketOf(21), 21);
  assert.equal(bucketOf(30), 21);
  assert.equal(bucketOf(31), 22);
  assert.equal(bucketOf(291), 25); // the largest delay in the measured month
  // A sub-minute value is whatever whole minute it has actually reached.
  assert.equal(bucketOf(5.9), 5);
});

/** A histogram with `count` departures in the bucket for `min` minutes late. */
function hist(...pairs: [min: number, count: number][]): number[] {
  const h = new Array<number>(BUCKET_EDGES.length).fill(0);
  for (const [min, count] of pairs) h[bucketOf(min)] += count;
  return h;
}

test('reads a percentile exactly where the buckets are one minute wide', () => {
  const h = hist([0, 30], [1, 40], [2, 20], [10, 10]);
  assert.equal(quantile(h, 0.5), 1);
  assert.equal(quantile(h, 0.9), 2);
  assert.equal(quantile(h, 0.95), 10);
});

test('interpolates across a wide tail bucket rather than pretending precision', () => {
  // 90 on time, 10 spread somewhere in the 31-45 minute bucket. The 95th
  // percentile is halfway into that bucket's mass, so halfway across its span.
  const h = hist([0, 90], [40, 10]);
  assert.equal(quantile(h, 0.95), 38);
});

test('the open-ended top bucket reports its own floor', () => {
  // Nothing above it to interpolate towards; the UI renders this as "91+".
  assert.equal(quantile(hist([0, 90], [200, 10]), 0.95), 91);
});

test('an empty histogram is zero, not a division by zero', () => {
  assert.equal(quantile(hist(), 0.5), 0);
});

/** `n` samples at one station, `late` of them past the threshold. */
function fill(agg: Aggregator, line: string, station: string, n: number, late: number) {
  for (let i = 0; i < n; i++) {
    agg.add(line, station, i < late ? ON_TIME_THRESHOLD_MIN + 4 : 1, false);
  }
}

test('reports the ordinary trip and the bad one, not their average', () => {
  const agg = new Aggregator();
  // A deliberately skewed line: mostly punctual, with a tail that would drag a
  // mean well above anything a rider usually sees.
  for (let i = 0; i < 700; i++) agg.add('l', 'A', 0, false);
  for (let i = 0; i < 200; i++) agg.add('l', 'A', 2, false);
  for (let i = 0; i < 100; i++) agg.add('l', 'A', 60, false);
  const { aggregate } = agg.result().l;
  assert.equal(aggregate.median, 0, 'the typical departure leaves on time');
  assert.equal(aggregate.p90, 2, 'nine in ten are within two minutes');
  assert.equal(aggregate.onTime, 0.9);
  // The mean would have been 6.2 min - worse than 90% of departures, and past
  // the on-time threshold for a line that meets it nine times out of ten.
});

test('scores on-time share over the departures that ran', () => {
  const agg = new Aggregator();
  fill(agg, 'l', 'A', 400, 100);
  const { aggregate, stations } = agg.result().l;
  assert.equal(aggregate.onTime, 0.75);
  assert.equal(stations.A.n, 400);
  assert.equal(stations.A.onTime, 0.75);
  assert.equal(stations.A.median, 1);
  assert.equal(stations.A.p90, ON_TIME_THRESHOLD_MIN + 4);
});

test('a cancellation counts against the cancel rate, not against punctuality', () => {
  const agg = new Aggregator();
  fill(agg, 'l', 'A', 200, 0);
  for (let i = 0; i < 50; i++) agg.add('l', 'A', 0, true);
  const { aggregate, hist: h } = agg.result().l;
  // Every train that ran was on time; a fifth of them never ran.
  assert.equal(aggregate.onTime, 1);
  assert.equal(aggregate.cancelRate, 0.2);
  assert.equal(aggregate.n, 250);
  // A cancelled departure has no delay, so it is not in the histogram either.
  assert.equal(
    h.reduce((a, b) => a + b, 0),
    200,
  );
});

test('breaks the line down by station, worst station included', () => {
  const agg = new Aggregator();
  fill(agg, 'l', 'Good', 100, 0);
  fill(agg, 'l', 'Bad', 100, 90);
  const { stations, aggregate } = agg.result().l;
  assert.equal(stations.Good.onTime, 1);
  assert.equal(stations.Bad.onTime, 0.1);
  assert.equal(aggregate.onTime, 0.55);
  // The breakdown carries the same pair of figures as the line itself.
  assert.equal(stations.Good.p90, 1);
  assert.equal(stations.Bad.median, ON_TIME_THRESHOLD_MIN + 4);
});

test('drops a station the line is merely diverted through, not calling at', () => {
  const agg = new Aggregator();
  // A line calling three times daily for a year at its real stops, plus a
  // handful of diversions through a station it does not serve. The diversions
  // are late, so worst-first would put them top of the ranking - the strongest
  // claim the panel makes, drawn from its weakest sample.
  for (const stop of ['A', 'B', 'C']) fill(agg, 'l', stop, 1000, 100);
  fill(agg, 'l', 'Diverted', 39, 39);
  const { stations, aggregate } = agg.result().l;
  assert.ok(!('Diverted' in stations), 'a diversion is not a calling pattern');
  assert.deepEqual(Object.keys(stations), ['A', 'B', 'C']);
  // Dropped from the breakdown, still counted in what the line did overall.
  assert.equal(aggregate.n, 3039);
});

test('the floor scales with the line, so a rural branch is still reportable', () => {
  const agg = new Aggregator();
  // Every station thin in absolute terms, but none thin *for this line* - a
  // flat national floor would silently delete the whole breakdown.
  for (const stop of ['A', 'B', 'C']) fill(agg, 'l', stop, 400, 40);
  assert.deepEqual(Object.keys(agg.result().l.stations), ['A', 'B', 'C']);
});

test('holds back a sample too small to mean anything', () => {
  const agg = new Aggregator();
  fill(agg, 'l', 'Real', 300, 0);
  const rare = Aggregator.MIN_STATION_SAMPLES - 1;
  fill(agg, 'l', 'Rare', rare, 0);
  const { stations, aggregate } = agg.result().l;
  assert.ok(!('Rare' in stations), 'a station seen a handful of times is not a finding');
  // Held back from the breakdown, still counted in the line's own total.
  assert.equal(aggregate.n, 300 + rare);

  const thin = new Aggregator();
  fill(thin, 'l', 'A', Aggregator.MIN_LINE_SAMPLES - 1, 0);
  assert.deepEqual(thin.result(), {});
});

test('a station with no realtime is dropped, not published as perfect', () => {
  const agg = new Aggregator();
  // 569 departures, every one at exactly zero delay, cancellations reported:
  // the Waldshut signature. Nothing here was ever measured.
  for (let i = 0; i < 569; i++) agg.add('l', 'Waldshut', 0, false);
  for (let i = 0; i < 2; i++) agg.add('l', 'Waldshut', 0, true);
  assert.deepEqual(agg.result(), {});

  // One late minute in a year is enough to show the station is measured, and
  // a near-perfect score is then reported as the real thing it is.
  const measured = new Aggregator();
  for (let i = 0; i < 569; i++) measured.add('l', 'Rottenbach', i === 0 ? 2 : 0, false);
  assert.equal(measured.result().l.aggregate.onTime, 1);
});

// ---------------------------------------------------------------------------
// Temporal breakdowns (Berlin local time-of-day and day-of-week)
// ---------------------------------------------------------------------------

test('classifies Berlin-local time-of-day bands across CET and CEST', () => {
  // Winter (CET = UTC+1): 05:30 Berlin = 04:30 UTC
  assert.equal(timeOfDayBand(at('2026-01-15T04:30:00Z')), 'night');
  assert.equal(timeOfDayBand(at('2026-01-15T05:00:00Z')), 'morning'); // 06:00 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T08:59:00Z')), 'morning'); // 09:59 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T09:00:00Z')), 'midday'); // 10:00 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T14:00:00Z')), 'afternoon'); // 15:00 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T19:00:00Z')), 'evening'); // 20:00 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T22:59:00Z')), 'evening'); // 23:59 Berlin
  assert.equal(timeOfDayBand(at('2026-01-15T23:00:00Z')), 'night'); // 00:00 Berlin next day

  // Summer (CEST = UTC+2): 08:00 UTC = 10:00 Berlin (midday), 22:30 UTC = 00:30 Berlin (night)
  assert.equal(timeOfDayBand(at('2026-07-15T08:00:00Z')), 'midday');
  assert.equal(timeOfDayBand(at('2026-07-15T22:30:00Z')), 'night');
});

test('computes Berlin-local day of week with 0=Mon..6=Sun', () => {
  // 2026-01-12 is a Monday
  assert.equal(berlinDayOfWeek(at('2026-01-12T12:00:00Z')), 0); // Mon
  assert.equal(berlinDayOfWeek(at('2026-01-16T12:00:00Z')), 4); // Fri
  assert.equal(berlinDayOfWeek(at('2026-01-17T12:00:00Z')), 5); // Sat
  assert.equal(berlinDayOfWeek(at('2026-01-18T12:00:00Z')), 6); // Sun
  // 23:30 UTC on Sunday in CET is 00:30 Monday in Berlin
  assert.equal(berlinDayOfWeek(at('2026-01-18T23:30:00Z')), 0);
});

test('aggregates byTimeOfDay and byDayOfWeek per line and network-wide with reporting floor', () => {
  const agg = new Aggregator();
  // Monday morning (08:00 Berlin = 07:00 UTC in Jan): 120 departures, 20% late
  const monMorning = at('2026-01-12T07:00:00Z');
  for (let i = 0; i < 120; i++) {
    agg.add('l1', 'A', i < 24 ? 10 : 1, false, monMorning);
  }
  // Friday afternoon (17:00 Berlin = 16:00 UTC in Jan): 100 departures, 50% late
  const friAfternoon = at('2026-01-16T16:00:00Z');
  for (let i = 0; i < 100; i++) {
    agg.add('l1', 'A', i < 50 ? 12 : 1, false, friAfternoon);
  }
  // Thin night bucket below MIN_TEMPORAL_SAMPLES (should be omitted)
  const sunNight = at('2026-01-18T02:00:00Z');
  for (let i = 0; i < Aggregator.MIN_TEMPORAL_SAMPLES - 1; i++) {
    agg.add('l1', 'A', 2, false, sunNight);
  }

  const line = agg.result().l1;
  assert.ok(line.byTimeOfDay);
  assert.equal(line.byTimeOfDay.morning?.onTime, 0.8);
  assert.equal(line.byTimeOfDay.morning?.n, 120);
  assert.equal(line.byTimeOfDay.afternoon?.onTime, 0.5);
  assert.equal(line.byTimeOfDay.afternoon?.n, 100);
  assert.equal(line.byTimeOfDay.night, undefined, 'below MIN_TEMPORAL_SAMPLES is omitted');

  assert.ok(line.byDayOfWeek);
  assert.equal(line.byDayOfWeek['0']?.onTime, 0.8);
  assert.equal(line.byDayOfWeek['4']?.onTime, 0.5);
  assert.equal(line.byDayOfWeek['6'], undefined);

  const net = agg.networkTemporal();
  assert.equal(net.byTimeOfDay?.morning?.onTime, 0.8);
  assert.equal(net.byTimeOfDay?.afternoon?.onTime, 0.5);
  assert.equal(net.byDayOfWeek?.['0']?.onTime, 0.8);
  assert.equal(net.byDayOfWeek?.['4']?.onTime, 0.5);
});

test('omits byTimeOfDay and byDayOfWeek when plannedTime is never supplied', () => {
  const agg = new Aggregator();
  fill(agg, 'l', 'A', 250, 25);
  const line = agg.result().l;
  assert.equal(line.byTimeOfDay, undefined);
  assert.equal(line.byDayOfWeek, undefined);
  assert.deepEqual(agg.networkTemporal(), {});
});

test('geographic qualifiers cannot attribute a row to a different town', () => {
  const lines = {
    a: ['Neustadt am Rübenberge', 'Bergheim bei Salzburg'],
    b: ['Neustadt (Dosse)', 'Mühlhausen (Thür)'],
  };
  const ix = buildIndex(
    lines,
    () => 'regional',
    () => 'RE8',
  );
  assert.equal(ix.match('re8', 'Neustadt (Dosse)'), 'b');
  assert.equal(ix.match('re8', 'Neustadt (Holst)'), null);
  assert.equal(ix.match('re8', 'Bergheim (Erft)'), null);
  assert.equal(ix.match('re8', 'Mühlhausen (Enz)'), null);
  const ld = buildLongDistanceIndex(lines, () => 'longdistance');
  assert.equal(ld.match(['Neustadt (Dosse)', 'Bergheim (Erft)']), null);
});

test('real station names retain compatible feed qualifiers and platform suffixes', () => {
  const real = JSON.parse(readFileSync('data/line-stations.json', 'utf8')) as Record<
    string,
    string[]
  >;
  const stationNames = new Set(Object.values(real).flat());
  for (const [feed, osm] of [
    ['Sand (Niederbay)', 'Sand (Niederbayern)'],
    ['Weilheim (Oberbay)', 'Weilheim (Oberbayern)'],
    ['Reinfeld (Holst)', 'Reinfeld (Holstein)'],
    ['Metzingen (Württ)', 'Metzingen (Württemberg)'],
    ['Ebstorf (Kr Uelzen)', 'Ebstorf'],
    ['Jesewitz (b Leipzig)', 'Jesewitz (bei Leipzig)'],
    ['Berlin Ostkreuz', 'Berlin Ostkreuz (Ostbahn)'],
    ['Neustadt (Weinstr) Hbf', 'Neustadt (Weinstraße) Hauptbahnhof'],
    ['Leipzig Hbf', 'Leipzig Hauptbahnhof (Tiefgleise)'],
    ['Münster (b Dieburg)', 'Münster(Hessen)'],
  ]) {
    assert.ok(stationNames.has(osm), osm);
    const ix = buildIndex(
      { line: [osm] },
      () => 'regional',
      () => 'RE1',
    );
    assert.equal(ix.match('re1', feed), 'line', `${feed} / ${osm}`);
  }
});

// Opt in with PUNCTUALITY_REPLAY=1. The committed scores contain station
// sets, not original ride IDs; long-distance sets are therefore proxies.
test(
  'replay committed scores against the pre-audit join',
  { skip: !process.env.PUNCTUALITY_REPLAY },
  async () => {
    const dir = resolve('.codex-tmp/punctuality-replay');
    mkdirSync(dir, { recursive: true });
    for (const file of ['punctuality.ts', 'stop-ids.ts']) {
      writeFileSync(`${dir}/${file}`, execFileSync('git', ['show', `e73d35c:pipeline/${file}`]));
    }
    const baseline = (await import(
      pathToFileURL(`${dir}/punctuality.ts`).href
    )) as typeof import('./punctuality.ts');
    const registry = JSON.parse(readFileSync('data/lines.json', 'utf8')) as {
      lines: { id: string; ref: string; mode: string }[];
    };
    const stations = JSON.parse(readFileSync('data/line-stations.json', 'utf8')) as Record<
      string,
      string[]
    >;
    const scores = JSON.parse(readFileSync('data/punctuality.json', 'utf8')) as {
      lines: Record<string, { stations: Record<string, unknown> }>;
    };
    const byId = new Map(registry.lines.map((line) => [line.id, line]));
    const mode = (id: string) => byId.get(id)?.mode;
    const ref = (id: string) => byId.get(id)?.ref;
    const oldRegional = baseline.buildIndex(stations, mode, ref);
    const newRegional = buildIndex(stations, mode, ref);
    const oldLong = baseline.buildLongDistanceIndex(stations, mode);
    const newLong = buildLongDistanceIndex(stations, mode);
    const counts = {
      pairs: 0,
      baseline: 0,
      current: 0,
      lost: 0,
      gained: 0,
      moved: 0,
      longSets: 0,
      longBaseline: 0,
      longCurrent: 0,
      longLost: 0,
      longGained: 0,
      longMoved: 0,
    };
    const losses: string[] = [];
    for (const [id, score] of Object.entries(scores.lines)) {
      const line = byId.get(id);
      if (!line) continue;
      const names = Object.keys(score.stations);
      if (line.mode === 'longdistance') {
        counts.longSets++;
        const before = oldLong.match(names),
          after = newLong.match(names);
        if (before) counts.longBaseline++;
        if (after) counts.longCurrent++;
        if (before && !after) counts.longLost++;
        if (!before && after) counts.longGained++;
        if (before && after && before !== after) counts.longMoved++;
      } else
        for (const name of names) {
          counts.pairs++;
          const key = normaliseRef(line.ref);
          const before = oldRegional.match(key, name),
            after = newRegional.match(key, name);
          if (before) counts.baseline++;
          if (after) counts.current++;
          if (before && !after) {
            counts.lost++;
            losses.push(`${id}\t${name}\t${before}`);
          }
          if (!before && after) counts.gained++;
          if (before && after && before !== after) counts.moved++;
        }
    }
    writeFileSync(`${dir}/losses.tsv`, losses.join('\n'));
    console.log('Punctuality replay:', counts, `losses: ${dir}/losses.tsv`);
  },
);

test('equal-base matches outrank fuzzy candidates and ties remain ambiguous', () => {
  const one = buildIndex(
    { a: ['Sand (Niederbayern) Nord'], b: ['Sand (Niederbayern) Norden'] },
    () => 'regional',
    () => 'RE1',
  );
  assert.equal(one.match('re1', 'Sand (Niederbay) Nord'), 'a');
  const two = buildIndex(
    { a: ['Sand (Niederbayern)'], b: ['Sand (Niederbayer)'] },
    () => 'regional',
    () => 'RE1',
  );
  assert.equal(two.match('re1', 'Sand (Niederbay)'), null);
});

test('real feed replay cases resolve to the expected line', () => {
  const registry = JSON.parse(readFileSync('data/lines.json', 'utf8')) as {
    lines: { id: string; ref: string; mode: string }[];
  };
  const stations = JSON.parse(readFileSync('data/line-stations.json', 'utf8')) as Record<
    string,
    string[]
  >;
  const cases = JSON.parse(readFileSync('pipeline/fixtures/punctuality-feed.json', 'utf8')) as {
    line_number: string;
    train_type: string;
    station: string;
    expected: string | null;
    recovered?: boolean;
  }[];
  const lines = new Map(registry.lines.map((line) => [line.id, line]));
  const ix = buildIndex(
    stations,
    (id) => lines.get(id)?.mode,
    (id) => lines.get(id)?.ref,
  );
  for (const [ref, station, expected] of [
    ['s41', 'Berlin Südkreuz', 'suburban|vbb|s41'],
    ['s41', 'Berlin Ostkreuz', 'suburban|vbb|s41'],
    ['s4', 'München Karlsplatz', 'suburban|mvv|s4'],
    ['s6', 'München-Laim Pbf', 'suburban|mvv|s6'],
    ['s5', 'Berlin Jannowitzbrücke', 'suburban|vbb|s5'],
  ])
    assert.equal(ix.match(ref, station), expected, station);
  const recovered = cases.filter((row) => row.recovered);
  assert.ok(recovered.length >= 10);
  const lost = recovered.filter(
    (row) => !ix.match(rowRef(row.line_number, row.train_type), row.station),
  );
  assert.ok(
    lost.length <= 0,
    `recovered feed pairs lost: ${lost.map((row) => row.station).join(', ')}`,
  );
  for (const row of cases)
    assert.equal(
      ix.match(rowRef(row.line_number, row.train_type), row.station),
      row.expected,
      `${row.line_number} / ${row.station}`,
    );
});

test('ambiguous fuzzy rows cannot jump to a different town', () => {
  for (const [feed, town, wrong] of [
    ['Biberach Süd', 'Biberach (Riß)', 'Südkreuz (Ringbahn)'],
    ['Burg (Dithm)', 'Burg (Dithmarschen)', 'Würzburg Hbf'],
    ['Berg (Pfalz)', 'Berg (Pfalz) Hbf', 'Nürnberg Hbf'],
    ['Münster (Westf) Hbf', 'Münster (Hessen)', 'Bahnhof'],
  ]) {
    const ix = buildIndex(
      { a: [town], b: [wrong] },
      () => 'regional',
      () => 'RE1',
    );
    assert.notEqual(ix.match('re1', feed), 'b', feed);
  }
});

test('a single fuzzy candidate cannot pull a row to another town or direction', () => {
  for (const [feed, wrong] of [
    ['Biberach Süd', 'Südkreuz (Ringbahn)'],
    ['Neustadt Süd', 'Hauptbahnhof Süd'],
    ['Steinach Süd', 'Hauptbahnhof Süd'],
    ['Halle-Neustadt', 'Neustadt(Kr Marburg)'],
    ['Halle-Neustadt', 'Neustadt (Schwarzwald)'],
    ['Halle-Neustadt', 'Neustadt'],
    ['Burg (Dithm)', 'Würzburg Hbf'],
    ['Münster (Westf) Hbf', 'Bahnhof'],
    ['Kahla (Thür)', 'Kahl (KVG)'],
    ['Sonneberg (Thür) Nord', 'Sonneberg Hbf'],
    ['Biberach Süd', 'Biberach Nord'],
  ]) {
    for (const stops of [[wrong], [wrong, 'Fulda']]) {
      const ix = buildIndex(
        { a: stops },
        () => 'regional',
        () => 'RB56',
      );
      assert.equal(ix.match('rb56', feed), null, `${feed} / ${stops.join(', ')}`);
    }
  }
  const ix = buildIndex(
    { a: ['Kahl (KVG)'], b: ['Biberach Süd'] },
    () => 'regional',
    () => 'RB56',
  );
  assert.equal(ix.match('rb56', 'Kahl (Main)'), 'a');
  assert.equal(ix.match('rb56', 'Biberach Süd'), 'b');
});

test('qualified suffix fragments and bare generic stations stay unsafe in reverse', () => {
  for (const [feed, wrong] of [
    ['Würzburg Hbf', 'Burg (Dithm)'],
    ['Nürnberg Hbf', 'Berg (Pfalz)'],
    ['Frankfurt (Main) Hbf', 'Bahnhof (S-Bahn)'],
  ]) {
    const ix = buildIndex(
      { a: [wrong, 'Fulda'] },
      () => 'regional',
      () => 'RE1',
    );
    assert.equal(ix.match('re1', feed), null, `${feed} / ${wrong}`);
  }
  // A nearby-town "b/bei" qualifier is the documented baseline exception only
  // when it qualifies the candidate, not the feed.
  const near = buildIndex(
    { a: ['Burg (b Magdeburg)'] },
    () => 'regional',
    () => 'RE1',
  );
  assert.equal(near.match('re1', 'Berlin-Charlottenburg'), 'a');
  const feedQualified = buildIndex(
    { a: ['Bauerbach'] },
    () => 'suburban',
    () => 'S4',
  );
  assert.equal(feedQualified.match('s4', 'Auerbach (b Mosbach)'), null);
});

test('explicit line aliases recover real missing OSM stops without suffix bleed', () => {
  const registry = JSON.parse(readFileSync('data/lines.json', 'utf8')) as {
    lines: { id: string; ref: string; mode: string }[];
  };
  const stations = JSON.parse(readFileSync('data/line-stations.json', 'utf8')) as Record<
    string,
    string[]
  >;
  const lines = new Map(registry.lines.map((line) => [line.id, line]));
  const ix = buildIndex(
    stations,
    (id) => lines.get(id)?.mode,
    (id) => lines.get(id)?.ref,
  );
  assert.equal(ix.match('re2', 'Geisingen'), 'regional|kvv;tgo;vsb;vhb|re 2');
  assert.equal(ix.match('re72', 'Aichstetten'), 'regional||re 72');
});

test('lowercase St matches Sankt like the full feed spelling', () => {
  const ix = buildIndex(
    { a: ['Sankt Wendel'] },
    () => 'regional',
    () => 'RE1',
  );
  assert.equal(ix.match('re1', 'St. Wendel'), 'a');
  assert.equal(ix.match('re1', 'st Wendel'), 'a');
});

test('weighted real-feed replay retains baseline coverage', () => {
  const registry = JSON.parse(readFileSync('data/lines.json', 'utf8')) as {
    lines: { id: string; ref: string; mode: string }[];
  };
  const stations = JSON.parse(readFileSync('data/line-stations.json', 'utf8')) as Record<
    string,
    string[]
  >;
  const rows = JSON.parse(readFileSync('pipeline/fixtures/punctuality-weighted.json', 'utf8')) as [
    string,
    string,
    number,
    string,
  ][];
  const lines = new Map(registry.lines.map((line) => [line.id, line]));
  const ix = buildIndex(
    stations,
    (id) => lines.get(id)?.mode,
    (id) => lines.get(id)?.ref,
  );
  let lost = 0;
  const moved: string[] = [];
  for (const [ref, station, count, expected] of rows) {
    const actual = ix.match(ref, station);
    if (!actual) lost += count;
    else if (actual !== expected)
      moved.push(`${ref} / ${station}: ${expected} -> ${actual} (${count})`);
  }
  assert.deepEqual(moved, [], 'baseline feed rows moved to another line');
  // Stricter cross-town/directional/glued-suffix/generic-Bahnhof checks add
  // ~1.8k rows that the baseline wrongly attributed to another line.
  assert.ok(lost <= 17600, `lost ${lost} baseline feed rows`);
});

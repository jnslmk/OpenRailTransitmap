import { punctualityPeriod } from '../shared/punctuality.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  assessItineraryReliability,
  forecastTransferMargin,
  scoresMissing,
  scoresNeeded,
  longDistanceStationAt,
} from './journey-reliability.ts';
import { journeyView } from './itinerary.ts';
import { reliabilityNotes } from './planner.ts';
import { t } from './strings.ts';
import type { Itinerary, Leg, LegPlace } from './routing.ts';
import type { LineScore, PunctualityFile } from './punctuality.ts';
import punctualityData from '../data/punctuality.json' with { type: 'json' };
import stationPositions from '../data/long-distance-stations.json' with { type: 'json' };

const EDGES = [...Array.from({ length: 21 }, (_, i) => i), 21, 31, 46, 61, 91];

function makeHist(entries: [min: number, count: number][]): number[] {
  const h = new Array<number>(EDGES.length).fill(0);
  for (const [min, count] of entries) {
    let idx = EDGES.length - 1;
    for (let i = 0; i < EDGES.length; i++) {
      if (i + 1 === EDGES.length || min < EDGES[i + 1]) {
        idx = i;
        break;
      }
    }
    h[idx] += count;
  }
  return h;
}

function makePlace(name: string, time: Date | null): LegPlace {
  return {
    name,
    stopId: null,
    lon: 10,
    lat: 52,
    scheduled: time,
    actual: time,
    track: null,
    tz: 'Europe/Berlin',
  };
}

function makeLeg(opts: {
  mode: string;
  transit?: boolean;
  line: string;
  from: string;
  to: string;
  start: Date;
  end: Date;
}): Leg {
  return {
    mode: opts.mode,
    transit: opts.transit ?? true,
    line: opts.line,
    headsign: opts.to,
    operator: 'DB',
    colour: null,
    from: makePlace(opts.from, opts.start),
    to: makePlace(opts.to, opts.end),
    seconds: Math.round((opts.end.getTime() - opts.start.getTime()) / 1000),
    metres: null,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: [],
  };
}

function makeItinerary(legs: Leg[]): Itinerary {
  const start = legs[0]?.from.scheduled ?? new Date('2026-01-14T10:00:00Z');
  const end = legs[legs.length - 1]?.to.scheduled ?? start;
  const transitCount = legs.filter((l) => l.transit).length;
  return {
    id: 'test-itin',
    start,
    end,
    seconds: Math.round((end.getTime() - start.getTime()) / 1000),
    transfers: Math.max(0, transitCount - 1),
    legs,
    bikeSeconds: 0,
    direct: transitCount === 0,
    fare: null,
  };
}

function makePunctuality(
  lines: Record<string, LineScore>,
  extra?: Partial<Pick<PunctualityFile, 'byTimeOfDay' | 'byDayOfWeek'>>,
): PunctualityFile {
  return {
    generated: '2026-08-18',
    source: 'test',
    attribution: 'test',
    window: { from: '2025-08', to: '2026-07', months: 12 },
    onTimeThresholdMin: 6,
    bucketEdges: EDGES,
    lines,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Berlin-local temporal helpers
// ---------------------------------------------------------------------------

test('punctualityPeriod respect Europe/Berlin DST and Mon=0..Sun=6', () => {
  // 2026-01-12 is Monday (CET = UTC+1)
  assert.equal(punctualityPeriod(new Date('2026-01-12T04:59:00Z')).tod, 'night'); // 05:59 Berlin
  assert.equal(punctualityPeriod(new Date('2026-01-12T05:00:00Z')).tod, 'morning'); // 06:00 Berlin
  assert.equal(punctualityPeriod(new Date('2026-01-12T09:00:00Z')).tod, 'midday'); // 10:00 Berlin
  assert.equal(punctualityPeriod(new Date('2026-01-12T14:00:00Z')).tod, 'afternoon'); // 15:00 Berlin
  assert.equal(punctualityPeriod(new Date('2026-01-12T19:00:00Z')).tod, 'evening'); // 20:00 Berlin
  assert.equal(punctualityPeriod(new Date('2026-01-12T09:00:00Z')).dow, 0); // Mon
  assert.equal(punctualityPeriod(new Date('2026-01-18T09:00:00Z')).dow, 6); // Sun
  // 2026-07-17 is Friday (CEST = UTC+2): 22:15 UTC = 00:15 Saturday Berlin
  assert.equal(punctualityPeriod(new Date('2026-07-17T22:15:00Z')).tod, 'night');
  assert.equal(punctualityPeriod(new Date('2026-07-17T22:15:00Z')).dow, 5); // Sat
});

// ---------------------------------------------------------------------------
// Leg matching (regional, suburban, ambiguous, long-distance composite)
// ---------------------------------------------------------------------------

test('disambiguates shared regional/suburban refs using station names and Hbf variants', () => {
  const hannoverS1: LineScore = {
    aggregate: { onTime: 0.9, median: 1, p90: 5, n: 5000, cancelRate: 0.01 },
    hist: makeHist([
      [0, 2500],
      [1, 1500],
      [4, 455],
      [8, 495],
    ]),
    stations: {
      'Hannover Hbf': { onTime: 0.88, median: 1, p90: 6, n: 2500 },
      Wunstorf: { onTime: 0.92, median: 1, p90: 4, n: 2500 },
    },
  };
  const berlinS1: LineScore = {
    aggregate: { onTime: 0.85, median: 2, p90: 7, n: 8000, cancelRate: 0.02 },
    hist: makeHist([
      [0, 3000],
      [2, 3664],
      [9, 1176],
    ]),
    stations: {
      'Berlin Hbf': { onTime: 0.85, median: 2, p90: 7, n: 4000 },
      'Potsdam Hbf': { onTime: 0.85, median: 2, p90: 7, n: 4000 },
    },
  };

  const punctuality = makePunctuality({
    'suburban|s-bahn hannover|s1': hannoverS1,
    'suburban|s-bahn berlin|s1': berlinS1,
  });

  // Leg uses full "Hauptbahnhof" spelling and parenthetical in line badge
  const itin = makeItinerary([
    makeLeg({
      mode: 'SUBURBAN',
      line: 'S 1 (Nord)',
      from: 'Hannover Hauptbahnhof',
      to: 'Wunstorf',
      start: new Date('2026-01-14T10:00:00Z'), // Wed 11:00 Berlin (midday)
      end: new Date('2026-01-14T10:25:00Z'),
    }),
  ]);

  const rel = assessItineraryReliability(itin, punctuality);
  assert.equal(rel.scoredLegs, 1);
  assert.equal(rel.legs[0].matchedLineId, 'suburban|s-bahn hannover|s1');
  assert.equal(rel.legs[0].fromStation, 'Hannover Hbf');
  assert.equal(rel.legs[0].toStation, 'Wunstorf');
  assert.equal(rel.legs[0].temporalSource, 'adjusted');
});

test('returns unscored when two regional lines equally match the same ref and stations', () => {
  const score: LineScore = {
    aggregate: { onTime: 0.8, median: 2, p90: 8, n: 1000, cancelRate: 0.01 },
    hist: makeHist([
      [0, 400],
      [2, 392],
      [10, 198],
    ]),
    stations: {
      'Hannover Hbf': { onTime: 0.8, median: 2, p90: 8, n: 500 },
      'Braunschweig Hbf': { onTime: 0.8, median: 2, p90: 8, n: 500 },
    },
  };
  const punctuality = makePunctuality({
    'regional|op-a|re 1': score,
    'regional|op-b|re 1': score,
  });

  const itin = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 1',
      from: 'Hannover Hbf',
      to: 'Braunschweig Hbf',
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T10:45:00Z'),
    }),
  ]);

  const rel = assessItineraryReliability(itin, punctuality);
  assert.equal(rel.scoredLegs, 0);
  assert.equal(rel.legs[0].scored, false);
  assert.equal(rel.legs[0].matchedLineId, null);
  assert.equal(rel.overall.onTime, null);
});

test('long-distance train number falls back to sample-weighted composite of lines serving the station pair', () => {
  // Two ICE lines share Berlin Hbf <-> München Hbf with different sample sizes and punctuality.
  const ice18: LineScore = {
    aggregate: { onTime: 0.6, median: 5, p90: 25, n: 1000, cancelRate: 0.05 },
    hist: makeHist([
      [0, 270],
      [3, 300],
      [12, 280],
      [25, 100],
    ]),
    stations: {
      'Berlin Hbf': { onTime: 0.65, median: 4, p90: 20, n: 500 },
      'München Hbf': { onTime: 0.55, median: 6, p90: 30, n: 500 },
    },
  };
  const ice28: LineScore = {
    aggregate: { onTime: 0.8, median: 2, p90: 12, n: 3000, cancelRate: 0.01 },
    hist: makeHist([
      [0, 1200],
      [2, 1176],
      [10, 494],
      [25, 100],
    ]),
    stations: {
      'Berlin Hbf': { onTime: 0.82, median: 2, p90: 10, n: 1500 },
      'München Hbf': { onTime: 0.78, median: 2, p90: 14, n: 1500 },
    },
  };

  const punctuality = makePunctuality({
    'longdistance|db|ice 18': ice18,
    'longdistance|db|ice 28': ice28,
  });

  // MOTIS returns train number "ICE 545", which doesn't match "ice 18" or "ice 28"
  const itin = makeItinerary([
    makeLeg({
      mode: 'HIGHSPEED_RAIL',
      line: 'ICE 545',
      from: 'Berlin Hauptbahnhof',
      to: 'München Hauptbahnhof',
      start: new Date('2026-01-13T10:00:00Z'), // Tue 11:00 Berlin (midday)
      end: new Date('2026-01-13T14:00:00Z'),
    }),
  ]);

  const rel = assessItineraryReliability(itin, punctuality);
  assert.equal(rel.scoredLegs, 1);
  assert.equal(rel.legs[0].scored, true);
  assert.deepEqual(rel.legs[0].matchedLineIds, [
    'longdistance|db|ice 18',
    'longdistance|db|ice 28',
  ]);
  assert.equal(rel.legs[0].n, 4000);
  // Sample-weighted aggregate onTime before temporal adj is ~0.751 (3x weight on 0.80, 1x on 0.60)
  // Tuesday midday multiplier is 1.02 * 1.00 = 1.02 -> ~0.766
  assert.ok(rel.legs[0].onTime! > 0.72 && rel.legs[0].onTime! < 0.82);
  // Band shares must sum to 1
  const bandSum = rel.legs[0].bands.reduce((s, b) => s + b.share, 0);
  assert.ok(Math.abs(bandSum - 1) < 1e-9);
});

// ---------------------------------------------------------------------------
// Measured vs empirical temporal adjustments
// ---------------------------------------------------------------------------

test('uses measured byTimeOfDay and byDayOfWeek when present and falls back to empirical multipliers otherwise', () => {
  const baseLine: LineScore = {
    aggregate: { onTime: 0.8, median: 2, p90: 10, n: 2000, cancelRate: 0.02 },
    hist: makeHist([
      [0, 800],
      [2, 768],
      [10, 392],
    ]),
    stations: {
      'Hamburg Hbf': { onTime: 0.8, median: 2, p90: 10, n: 1000 },
      'Bremen Hbf': { onTime: 0.8, median: 2, p90: 10, n: 1000 },
    },
  };

  const withMeasured: LineScore = {
    ...baseLine,
    byTimeOfDay: {
      afternoon: { onTime: 0.64, median: 4, p90: 16, n: 400 }, // 0.8x aggregate
    },
    byDayOfWeek: {
      '4': { onTime: 0.72, median: 3, p90: 14, n: 300 }, // 0.9x aggregate
    },
  };

  // Friday 17:00 Berlin = 16:00 UTC in Jan
  const friAfternoon = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 4',
      from: 'Hamburg Hbf',
      to: 'Bremen Hbf',
      start: new Date('2026-01-16T16:00:00Z'),
      end: new Date('2026-01-16T17:10:00Z'),
    }),
  ]);
  // Sunday 12:00 Berlin = 11:00 UTC in Jan
  const sunMidday = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 4',
      from: 'Hamburg Hbf',
      to: 'Bremen Hbf',
      start: new Date('2026-01-18T11:00:00Z'),
      end: new Date('2026-01-18T12:10:00Z'),
    }),
  ]);

  const measuredRel = assessItineraryReliability(
    friAfternoon,
    makePunctuality({ 'regional|metronom|re 4': withMeasured }),
  );
  assert.equal(measuredRel.legs[0].temporalSource, 'measured');
  // 0.8 * (0.64/0.8) * (0.72/0.8) = 0.8 * 0.8 * 0.9 = 0.576
  assert.equal(measuredRel.legs[0].onTime, 0.576);

  // Without measured temporal data, empirical fallback applies
  const adjustedFri = assessItineraryReliability(
    friAfternoon,
    makePunctuality({ 'regional|metronom|re 4': baseLine }),
  );
  const adjustedSun = assessItineraryReliability(
    sunMidday,
    makePunctuality({ 'regional|metronom|re 4': baseLine }),
  );
  assert.equal(adjustedFri.legs[0].temporalSource, 'adjusted');
  assert.equal(adjustedSun.legs[0].temporalSource, 'adjusted');
  assert.ok(
    adjustedFri.legs[0].onTime! < adjustedSun.legs[0].onTime!,
    'Friday afternoon should be less punctual than Sunday midday',
  );
});

// ---------------------------------------------------------------------------
// Transfer catch probability and overall multi-leg reliability
// ---------------------------------------------------------------------------

test('uses both services’ station-adjusted delay and cancellation history to score a change', () => {
  // Leg 1 arrives at Hannover Hbf (worse than line average), Leg 2 departs from Hannover Hbf.
  const leg1Line: LineScore = {
    aggregate: { onTime: 0.8, median: 2, p90: 12, n: 1000, cancelRate: 0.05 },
    // 950 ran: 500 at 0 min, 260 at 3 min (760/950 = 0.80 onTime), 95 at 10 min, 95 in 21-30 min bucket
    hist: makeHist([
      [0, 500],
      [3, 260],
      [10, 95],
      [25, 95],
    ]),
    stations: {
      Göttingen: { onTime: 0.9, median: 1, p90: 6, n: 500 },
      'Hannover Hbf': { onTime: 0.7, median: 3, p90: 15, n: 500 },
    },
  };
  const leg2Line: LineScore = {
    aggregate: { onTime: 0.9, median: 1, p90: 5, n: 2000, cancelRate: 0.01 },
    hist: makeHist([
      [0, 1200],
      [2, 582],
      [8, 198],
    ]),
    stations: {
      'Hannover Hbf': { onTime: 0.9, median: 1, p90: 5, n: 1000 },
      'Bremen Hbf': { onTime: 0.9, median: 1, p90: 5, n: 1000 },
    },
  };

  // Use neutral measured temporal data (= 1.0 ratio) to isolate station + histogram math
  const neutralTemporal = {
    byTimeOfDay: { midday: { onTime: 0.8, median: 2, p90: 10, n: 500 } },
    byDayOfWeek: { '2': { onTime: 0.8, median: 2, p90: 10, n: 500 } },
  };
  const punctuality = makePunctuality({
    'regional|metronom|re 2': { ...leg1Line, ...neutralTemporal },
    'regional|db|re 8': {
      ...leg2Line,
      byTimeOfDay: { midday: { onTime: 0.9, median: 1, p90: 5, n: 500 } },
      byDayOfWeek: { '2': { onTime: 0.9, median: 1, p90: 5, n: 500 } },
    },
  });

  // Tight zero-walk transfer: 4 min window -> 1 min default walk buffer -> 3 min slack
  const tightItin = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 2',
      from: 'Göttingen',
      to: 'Hannover Hbf',
      start: new Date('2026-01-14T10:00:00Z'), // Wed 11:00 Berlin (midday)
      end: new Date('2026-01-14T11:00:00Z'),
    }),
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 8',
      from: 'Hannover Hbf',
      to: 'Bremen Hbf',
      start: new Date('2026-01-14T11:04:00Z'),
      end: new Date('2026-01-14T12:15:00Z'),
    }),
  ]);

  const tightRel = assessItineraryReliability(tightItin, punctuality);
  assert.equal(tightRel.totalTransfers, 1);
  assert.equal(tightRel.scoredTransfers, 1);
  assert.equal(tightRel.transfers[0].transferMinutes, 4);
  assert.equal(tightRel.transfers[0].walkMinutes, 1);
  assert.equal(tightRel.transfers[0].slackMinutes, 3);
  // The onward 8-minute delay sometimes lets the incoming 10-minute delay fit.
  // Both cancellation rates still apply: (0.7 + 0.1 * 0.15) * 0.95 * 0.99.
  assert.equal(tightRel.transfers[0].catchProbability, 0.672);
  assert.equal(tightRel.transfers[0].risk, 'tight');
  assert.deepEqual(tightRel.overall.allTransfersCatchRange, {
    lower: tightRel.transfers[0].catchProbability,
    upper: tightRel.transfers[0].catchProbability,
  });
  assert.equal(tightRel.overall.onTime, null);
  assert.equal(tightRel.overall.cancelRate, null);

  // Comfortable transfer with 5-min walk leg and 30-min window -> 25 min slack (midpoint of 21-30 bucket)
  const comfyItin = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 2',
      from: 'Göttingen',
      to: 'Hannover Hbf',
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T11:00:00Z'),
    }),
    makeLeg({
      mode: 'WALK',
      transit: false,
      line: '',
      from: 'Hannover Hbf',
      to: 'Hannover Hbf',
      start: new Date('2026-01-14T11:00:00Z'),
      end: new Date('2026-01-14T11:05:00Z'),
    }),
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 8',
      from: 'Hannover Hbf',
      to: 'Bremen Hbf',
      start: new Date('2026-01-14T11:30:00Z'),
      end: new Date('2026-01-14T12:40:00Z'),
    }),
  ]);

  const comfyRel = assessItineraryReliability(comfyItin, punctuality);
  assert.equal(comfyRel.transfers[0].transferMinutes, 30);
  assert.equal(comfyRel.transfers[0].walkMinutes, 5);
  assert.equal(comfyRel.transfers[0].slackMinutes, 25);
  // Late mass = 0.30 split equally between bucket 10 (0.15) and bucket 21-30 (0.15).
  // At slack=25, 5/10 of bucket 21-30 is caught: P(delay <= 25) = 0.70 + 0.15 + 0.075 = 0.925.
  // Times (1 - 0.05) = 0.87875 -> 0.879 -> 'comfortable'
  assert.equal(comfyRel.transfers[0].catchProbability, 0.885);
  assert.equal(comfyRel.transfers[0].risk, 'comfortable');

  // Risky transfer: 1 min window -> 0 min slack -> only bucket 0 caught
  const riskyItin = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 2',
      from: 'Göttingen',
      to: 'Hannover Hbf',
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T11:00:00Z'),
    }),
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 8',
      from: 'Hannover Hbf',
      to: 'Bremen Hbf',
      start: new Date('2026-01-14T11:01:00Z'),
      end: new Date('2026-01-14T12:10:00Z'),
    }),
  ]);
  const riskyRel = assessItineraryReliability(riskyItin, punctuality);
  assert.equal(riskyRel.transfers[0].slackMinutes, 0);
  assert.equal(riskyRel.transfers[0].risk, 'risky');
  assert.ok(riskyRel.transfers[0].catchProbability! < 0.65);

  const third = makeLeg({
    mode: 'REGIONAL_RAIL',
    line: 'RE 2',
    from: 'Hannover Hbf',
    to: 'Göttingen',
    start: new Date('2026-01-14T11:10:00Z'),
    end: new Date('2026-01-14T12:15:00Z'),
  });
  const back = {
    ...tightItin.legs[1],
    to: makePlace('Hannover Hbf', new Date('2026-01-14T11:06:00Z')),
  };
  const full = assessItineraryReliability(
    makeItinerary([tightItin.legs[0], back, third]),
    punctuality,
  );
  const [first, second] = full.transfers.map((change) => change.catchProbability!);
  assert.equal(full.scoredTransfers, 2);
  assert.deepEqual(full.overall.allTransfersCatchRange, {
    lower: Math.round(Math.max(0, first + second - 1) * 1000) / 1000,
    upper: Math.min(first, second),
  });
  const partial = assessItineraryReliability(
    makeItinerary([tightItin.legs[0], back, { ...third, line: 'Unknown' }]),
    punctuality,
  );
  assert.equal(partial.scoredTransfers, 1);
  assert.equal(partial.overall.allTransfersCatchRange, null);

  const cancelled = makeItinerary([tightItin.legs[0], { ...tightItin.legs[1], cancelled: true }]);
  assert.equal(assessItineraryReliability(cancelled, punctuality).transfers[0].catchProbability, 0);
  const noScheduledDeparture = makeItinerary([
    tightItin.legs[0],
    { ...tightItin.legs[1], from: { ...tightItin.legs[1].from, scheduled: null } },
  ]);
  assert.equal(
    assessItineraryReliability(noScheduledDeparture, punctuality).transfers[0].catchProbability,
    null,
  );

  const thin = makePunctuality({
    ...punctuality.lines,
    'regional|db|re 8': {
      ...leg2Line,
      stations: {
        ...leg2Line.stations,
        'Hannover Hbf': { ...leg2Line.stations['Hannover Hbf'], n: 9 },
      },
    },
  });
  assert.equal(assessItineraryReliability(tightItin, thin).transfers[0].catchProbability, null);
  const sampled = makePunctuality({
    ...punctuality.lines,
    'regional|db|re 8': { ...leg2Line, sampled: punctuality.window },
  });
  assert.equal(assessItineraryReliability(tightItin, sampled).transfers[0].catchProbability, null);

  const walk = {
    ...makeLeg({
      mode: 'WALK',
      transit: false,
      line: '',
      from: 'Hannover Hbf',
      to: 'Hannover Hbf',
      start: new Date('2026-01-14T11:00:00Z'),
      end: new Date('2026-01-14T11:04:01Z'),
    }),
  };
  const short = makeItinerary([tightItin.legs[0], walk, tightItin.legs[1]]);
  assert.equal(assessItineraryReliability(short, punctuality).transfers[0].catchProbability, 0);
});

test('fresh endpoint forecasts describe a timing scenario only when both report', () => {
  const now = new Date('2026-01-14T11:00:00Z');
  const arrives = new Date('2026-01-14T11:10:00Z');
  const leaves = new Date('2026-01-14T11:13:00Z');
  const incoming = makeLeg({
    mode: 'REGIONAL_RAIL',
    line: 'RE1',
    from: 'A',
    to: 'B',
    start: now,
    end: arrives,
  });
  const onward = makeLeg({
    mode: 'REGIONAL_RAIL',
    line: 'RE2',
    from: 'B',
    to: 'C',
    start: leaves,
    end: leaves,
  });
  incoming.to.actual = new Date('2026-01-14T11:12:30Z');
  onward.from.actual = new Date('2026-01-14T11:15:30Z');
  const change = journeyView(makeItinerary([incoming, onward])).interchanges[0];
  assert.equal(forecastTransferMargin(change, now, now), null);
  incoming.to.timeReported = true;
  assert.equal(forecastTransferMargin(change, now, now), null);
  onward.from.timeReported = true;
  assert.equal(forecastTransferMargin(change, now, now), 2);
  change.walkingSeconds = 181;
  assert.equal(forecastTransferMargin(change, now, now), -1 / 60);
  assert.equal(forecastTransferMargin(change, new Date(+now - 121_000), now), null);
  onward.from.departureObserved = true;
  assert.equal(forecastTransferMargin(change, now, now), null);
});

test('handles unscored final leg and direct non-transit itineraries gracefully', () => {
  const reLine: LineScore = {
    aggregate: { onTime: 0.85, median: 1, p90: 7, n: 1000, cancelRate: 0.02 },
    hist: makeHist([
      [0, 500],
      [2, 333],
      [10, 147],
    ]),
    stations: {
      'Hannover Hbf': { onTime: 0.85, median: 1, p90: 7, n: 500 },
      Celle: { onTime: 0.85, median: 1, p90: 7, n: 500 },
    },
    byTimeOfDay: { midday: { onTime: 0.85, median: 1, p90: 7, n: 300 } },
    byDayOfWeek: { '2': { onTime: 0.85, median: 1, p90: 7, n: 300 } },
  };
  const punctuality = makePunctuality({ 'regional|metronom|re 2': reLine });

  // Leg 1 RE 2 (scored) -> Leg 2 local BUS (unscored)
  const mixedItin = makeItinerary([
    makeLeg({
      mode: 'REGIONAL_RAIL',
      line: 'RE 2',
      from: 'Hannover Hbf',
      to: 'Celle',
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T10:25:00Z'),
    }),
    makeLeg({
      mode: 'BUS',
      line: 'Bus 100',
      from: 'Celle',
      to: 'Celle Schloss',
      start: new Date('2026-01-14T10:35:00Z'),
      end: new Date('2026-01-14T10:45:00Z'),
    }),
  ]);
  const mixedRel = assessItineraryReliability(mixedItin, punctuality);
  assert.equal(mixedRel.scoredLegs, 1);
  assert.equal(mixedRel.totalTransitLegs, 2);
  assert.equal(mixedRel.scoredTransfers, 0);
  assert.equal(mixedRel.legs[1].scored, false);
  assert.equal(mixedRel.overall.onTime, null);
  assert.equal(mixedRel.overall.allTransfersCatchRange, null);

  // Direct walk itinerary
  const walkItin = makeItinerary([
    makeLeg({
      mode: 'WALK',
      transit: false,
      line: '',
      from: 'A',
      to: 'B',
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T10:15:00Z'),
    }),
  ]);
  const walkRel = assessItineraryReliability(walkItin, punctuality);
  assert.equal(walkRel.totalTransitLegs, 0);
  assert.equal(walkRel.scoredLegs, 0);
  assert.equal(walkRel.overall.onTime, null);
  assert.deepEqual(walkRel.overall.bands, []);
});

test('names the scores a journey needs, and waits for all of them', () => {
  const score = (stations: string[]): LineScore => ({
    aggregate: { onTime: 0.9, median: 1, p90: 5, n: 100, cancelRate: 0 },
    hist: makeHist([[0, 100]]),
    stations: Object.fromEntries(
      stations.map((name) => [name, { onTime: 0.9, median: 1, p90: 5, n: 50 }]),
    ),
  });
  const all: Record<string, LineScore> = {
    'suburban|gvh|s 1': score(['Hannover Hbf', 'Haste']),
    'suburban|vrr|s1': score(['Dortmund Hbf', 'Haste']),
    'suburban|gvh|s 2': score(['Hannover Hbf']),
    'longdistance||ice 10': score(['Hannover Hbf', 'Berlin Hbf']),
    'longdistance||ic 56': score(['Hannover Hbf', 'Berlin Hbf']),
  };
  const counts = Object.fromEntries(Object.keys(all).map((id) => [id, 100]));
  const at = new Date('2026-01-14T10:00:00Z');
  const leg = (mode: string, ref: string, from: string, to: string) =>
    makeItinerary([makeLeg({ mode, line: ref, from, to, start: at, end: at })]);
  const s1 = leg('SUBURBAN', 'S1', 'Hannover Hbf', 'Haste');
  const ice = leg('HIGHSPEED_RAIL', 'ICE 545', 'Hannover Hbf', 'Berlin Hbf');
  const matched = (it: Itinerary, lines: string[]) =>
    assessItineraryReliability(it, {
      ...makePunctuality(Object.fromEntries(lines.map((id) => [id, all[id]]))),
      counts,
    }).legs[0].matchedLineIds;

  const index = { ...makePunctuality({}), counts };
  assert.deepEqual(scoresNeeded([s1], index), {
    lines: ['suburban|gvh|s 1', 'suburban|vrr|s1'],
    longDistance: false,
  });
  assert.deepEqual(scoresNeeded([ice], index), { lines: [], longDistance: true });

  const having = (...ids: string[]) => ({
    ...makePunctuality(Object.fromEntries(ids.map((id) => [id, all[id]]))),
    counts,
  });
  assert.ok(scoresMissing(s1, having('suburban|vrr|s1')));
  assert.ok(!scoresMissing(s1, having('suburban|gvh|s 1', 'suburban|vrr|s1')));
  assert.ok(scoresMissing(ice, having('longdistance||ic 56')));
  assert.ok(!scoresMissing(ice, having('longdistance||ic 56', 'longdistance||ice 10')));

  // The only candidate loaded is not the only candidate.
  assert.deepEqual(matched(s1, ['suburban|vrr|s1']), []);
  assert.deepEqual(matched(s1, ['suburban|gvh|s 1', 'suburban|vrr|s1']), ['suburban|gvh|s 1']);
  assert.deepEqual(matched(ice, ['longdistance||ic 56']), []);
  assert.equal(matched(ice, ['longdistance||ic 56', 'longdistance||ice 10']).length, 2);
});

// Names and positions as Transitous returned them.
const FEED_STOPS: [name: string, lat: number, lon: number, recorded: string][] = [
  ['Mannheim, Hauptbahnhof', 49.4791, 8.4699, 'Mannheim Hbf'],
  ['Braunschweig, Hauptbahnhof', 52.2522, 10.5403, 'Braunschweig Hbf'],
  ['Freiburg Hauptbahnhof', 47.9979, 7.8414, 'Freiburg (Breisgau) Hbf'],
  ['Freiburg (Brsg) Hbf', 47.9978, 7.8411, 'Freiburg (Breisgau) Hbf'],
  ['Fulda Bahnhof', 50.5549, 9.6842, 'Fulda'],
  ['Frankfurt (M) Hbf', 50.1071, 8.6638, 'Frankfurt (Main) Hbf'],
  ['Frankfurt (Oder), Bahnhof', 52.3364, 14.5465, 'Frankfurt (Oder)'],
  [
    'Frankfurt (Main) Flughafen Regionalbahnhof',
    50.0512,
    8.5713,
    'Frankfurt (Main) Flughafen Regionalbahnhof',
  ],
  ['Frankfurt Flughafen Fernb', 50.0532, 8.5701, 'Frankfurt am Main Flughafen Fernbahnhof'],
  ['Ostbahnhof', 48.1274, 11.6048, 'München Ost'],
];

test('finds the recorded station at a feed stop however the feed spells it', () => {
  for (const [name, lat, lon, recorded] of FEED_STOPS) {
    assert.equal(longDistanceStationAt({ lat, lon }), recorded, name);
  }
  // Basel SBB and a point between Mannheim and Frankfurt are no recorded station.
  assert.equal(longDistanceStationAt({ lat: 47.5476, lon: 7.5896 }), null);
  assert.equal(longDistanceStationAt({ lat: 49.8, lon: 8.55 }), null);
});

test('places every long-distance station the delay record scores', () => {
  const recorded = new Set(
    Object.entries(punctualityData.lines)
      .filter(([id]) => id.startsWith('longdistance|'))
      .flatMap(([, line]) => Object.keys(line.stations)),
  );
  const missing = [...recorded].filter((name) => !Object.hasOwn(stationPositions, name));
  // A newly recorded station waits for the next position build; many mean it was skipped.
  assert.ok(
    missing.length <= recorded.size / 50,
    `run build:long-distance-stations: ${missing.join()}`,
  );
});

test('scores a long-distance leg by stop position, never by a look-alike name', () => {
  const sample = { onTime: 0.6, median: 4, p90: 20, n: 100 };
  const score: LineScore = {
    aggregate: { ...sample, cancelRate: 0 },
    hist: makeHist([
      [0, 60],
      [10, 40],
    ]),
    stations: { 'Mannheim Hbf': sample, 'Freiburg (Breisgau) Hbf': sample },
  };
  const punctuality = makePunctuality({ 'longdistance||ice 12': score });
  const at = (name: string, lat: number, lon: number): LegPlace => ({
    ...makePlace(name, new Date('2026-01-14T10:00:00Z')),
    lat,
    lon,
  });
  const ice = (from: LegPlace, to: LegPlace): Itinerary => {
    const leg = makeLeg({
      mode: 'HIGHSPEED_RAIL',
      line: 'ICE 1279',
      from: from.name,
      to: to.name,
      start: new Date('2026-01-14T10:00:00Z'),
      end: new Date('2026-01-14T11:30:00Z'),
    });
    return makeItinerary([{ ...leg, from, to }]);
  };
  const mannheim = at('Mannheim, Hauptbahnhof', 49.4791, 8.4699);

  const [leg] = assessItineraryReliability(
    ice(mannheim, at('Freiburg Hauptbahnhof', 47.9979, 7.8414)),
    punctuality,
  ).legs;
  assert.equal(leg.fromStation, 'Mannheim Hbf');
  assert.equal(leg.toStation, 'Freiburg (Breisgau) Hbf');

  // Same words, another town: no station there, and the name alone is not enough.
  const elsewhere = at('Freiburg Hauptbahnhof', 53.82, 9.29);
  assert.equal(assessItineraryReliability(ice(mannheim, elsewhere), punctuality).scoredLegs, 0);
});

test('planReliabilityOnTime wording is unambiguous at low percentages', () => {
  assert.equal(t().planReliabilityOnTime(6), 'chance of arriving on time (<6 min)');
});

test('matchSource and reliabilityNotes distinguish corridor estimates from direct line matches', () => {
  const sample = { onTime: 0.55, median: 5, p90: 22, n: 500 };
  const score = (stations: string[]): LineScore => ({
    aggregate: { ...sample, cancelRate: 0.02 },
    hist: makeHist([
      [0, 55],
      [10, 45],
    ]),
    stations: Object.fromEntries(stations.map((s) => [s, sample])),
  });
  const at = new Date('2026-01-14T10:00:00Z');
  const leg = (mode: string, line: string, from: string, to: string) =>
    makeItinerary([makeLeg({ mode, line, from, to, start: at, end: at })]);

  // Regional direct line match: no corridor note.
  const regPunct = makePunctuality({
    'regional|db|re 1': score(['Hannover Hbf', 'Bremen Hbf']),
  });
  const regRel = assessItineraryReliability(
    leg('REGIONAL_RAIL', 'RE 1', 'Hannover Hbf', 'Bremen Hbf'),
    regPunct,
  );
  assert.equal(regRel.legs[0].matchSource, 'line');
  assert.ok(!reliabilityNotes(regRel).some((n) => n.includes('Long-distance')));

  // Direct long-distance ref match (line ref, not train number): no corridor note.
  const directLdPunct = makePunctuality({
    'longdistance||ice 12': score(['Hannover Hbf', 'Berlin Hbf']),
  });
  const directLdRel = assessItineraryReliability(
    leg('HIGHSPEED_RAIL', 'ICE 12', 'Hannover Hbf', 'Berlin Hbf'),
    directLdPunct,
  );
  assert.equal(directLdRel.legs[0].matchSource, 'line');
  assert.ok(!reliabilityNotes(directLdRel).some((n) => n.includes('Long-distance')));

  // Long-distance train number matching a single line serving both stations.
  const singleCorridorRel = assessItineraryReliability(
    leg('HIGHSPEED_RAIL', 'ICE 642', 'Hannover Hbf', 'Berlin Hbf'),
    directLdPunct,
  );
  assert.equal(singleCorridorRel.legs[0].matchSource, 'corridor');
  assert.equal(singleCorridorRel.legs[0].matchedLineIds.length, 1);
  assert.ok(reliabilityNotes(singleCorridorRel).includes(t().planReliabilityCorridorNote(false)));

  // Long-distance train number combining multiple lines serving both stations.
  const multiLdPunct = makePunctuality({
    'longdistance||ice 10': score(['Hannover Hbf', 'Berlin Hbf']),
    'longdistance||ice 12': score(['Hannover Hbf', 'Berlin Hbf']),
  });
  const multiCorridorRel = assessItineraryReliability(
    leg('HIGHSPEED_RAIL', 'ICE 642', 'Hannover Hbf', 'Berlin Hbf'),
    multiLdPunct,
  );
  assert.equal(multiCorridorRel.legs[0].matchSource, 'corridor');
  assert.equal(multiCorridorRel.legs[0].matchedLineIds.length, 2);
  assert.ok(reliabilityNotes(multiCorridorRel).includes(t().planReliabilityCorridorNote(true)));

  // Unscored leg: matchSource is null and no corridor note.
  const unscoredRel = assessItineraryReliability(
    leg('HIGHSPEED_RAIL', 'ICE 999', 'Nowhere', 'Elsewhere'),
    multiLdPunct,
  );
  assert.equal(unscoredRel.legs[0].matchSource, null);
  assert.ok(!reliabilityNotes(unscoredRel).some((n) => n.includes('Long-distance')));
});

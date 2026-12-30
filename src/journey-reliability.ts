/**
 * Connection reliability and transfer catch probability engine.
 *
 * Combines historical Deutsche Bahn delay histograms (`data/punctuality.json`)
 * with station-specific scores, Berlin-local time-of-day / day-of-week
 * patterns, and interchange slack times to estimate:
 *   1. Per-leg adjusted punctuality, delay percentiles, and 5-band breakdown.
 *   2. Per-interchange transfer catch probability and risk classification.
 *   3. Overall itinerary reliability across all transit legs and transfers.
 *
 * All delay probabilities are derived directly from the empirical zero-inflated
 * long-tail histogram — never from a Gaussian approximation.
 */

import longDistanceStations from '../data/long-distance-stations.json' with { type: 'json' };
import type { Itinerary, Leg, LegPlace } from './routing.ts';
import { histogramQuantile, punctualityPeriod } from '../shared/punctuality.ts';
import { normaliseLineRef } from '../shared/line-ref.ts';
import { journeyView, type Interchange } from './itinerary.ts';
import {
  stationScoreName,
  type Band,
  type LineScore,
  type PunctualityFile,
  type StationScore,
  type TimeOfDayBand,
} from './punctuality.ts';

export type { TimeOfDayBand };

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type TemporalSource = 'measured' | 'adjusted';

export type MatchSource = 'line' | 'corridor';

export type TransferRisk = 'comfortable' | 'tight' | 'risky' | 'unknown';

export interface LegReliability {
  /** Index of this leg in `itinerary.legs`. */
  legIndex: number;
  /** 1-based transit leg number (matches `JourneyLeg.number`). */
  transitNumber: number;
  /** Display line badge from MOTIS (e.g. `RE 1`, `S1`, `ICE 545`). */
  line: string;
  /** Response-side transit mode from MOTIS. */
  mode: string;
  /** Primary matched key in `punctuality.lines`, or `null` if unscored. */
  matchedLineId: string | null;
  /** All matched keys in `punctuality.lines` (length > 1 for composite long-distance matches). */
  matchedLineIds: string[];
  /** Matched departure station name in `score.stations`, or `null`. */
  fromStation: string | null;
  /** Matched arrival station name in `score.stations`, or `null`. */
  toStation: string | null;
  scored: boolean;
  /** Adjusted share of departures running under `onTimeThresholdMin` late, 0..1. */
  onTime: number | null;
  /** Adjusted median delay in whole minutes. */
  median: number | null;
  /** Adjusted 90th-percentile delay in whole minutes. */
  p90: number | null;
  /** Cancellation share over all scheduled departures, 0..1. */
  cancelRate: number | null;
  /** Sample size backing the matched line (or composite). */
  n: number | null;
  /** Adjusted 5-band breakdown over all scheduled departures (including cancelled). */
  bands: Band[];
  /** Berlin-local time-of-day band at leg departure. */
  timeOfDay: TimeOfDayBand;
  /** Berlin-local day of week at leg departure (0 = Mon .. 6 = Sun). */
  dayOfWeek: number;
  /** Whether temporal adjustment used measured data or empirical DB multipliers. */
  temporalSource: TemporalSource | null;
  /** Whether the leg matched a line directly or fell back to long-distance lines serving both stations. */
  matchSource: MatchSource | null;
}

export interface TransferReliability {
  /** 1-based interchange number (matches `Interchange.number`). */
  number: number;
  /** Index of the arriving transit leg in `itinerary.legs`. */
  arrivalLegIndex: number;
  /** Index of the departing transit leg in `itinerary.legs`. */
  departureLegIndex: number;
  /** Interchange station label (matches `Interchange.label`). */
  station: string;
  /** Scheduled transfer window in minutes. */
  transferMinutes: number;
  /** Walking / platform-change time in minutes (minimum 1 min). */
  walkMinutes: number;
  /** Effective slack available to absorb arriving-train delay, in minutes. */
  slackMinutes: number;
  /** Historical estimate of catching the connecting service, or null without enough evidence. */
  catchProbability: number | null;
  risk: TransferRisk;
}

export interface OverallReliability {
  /** Overall probability of arriving without significant delay, 0..1, or `null` if unscored. */
  onTime: number | null;
  /** Bounds from the estimated marginals, available only when every change is scored. */
  allTransfersCatchRange: { lower: number; upper: number } | null;
  /** Combined 5-band breakdown across scored legs for the summary bar. */
  bands: Band[];
  /** Combined median delay in whole minutes, or `null` if unscored. */
  median: number | null;
  /** Combined 90th-percentile delay in whole minutes, or `null` if unscored. */
  p90: number | null;
  /** Single-service cancellation share, or null without a single scored service. */
  cancelRate: number | null;
}

export interface JourneyReliability {
  legs: LegReliability[];
  transfers: TransferReliability[];
  overall: OverallReliability;
  scoredLegs: number;
  totalTransitLegs: number;
  scoredTransfers: number;
  totalTransfers: number;
}

// ---------------------------------------------------------------------------
// Empirical DB fallback temporal multipliers (relative to daily/weekly mean)
// ---------------------------------------------------------------------------

const EMPIRICAL_TOD_MULTIPLIER: Record<TimeOfDayBand, number> = {
  night: 1.04,
  morning: 0.97,
  midday: 1.02,
  afternoon: 0.95,
  evening: 1.01,
};

/** 0 = Mon .. 6 = Sun. Friday is DB's busiest/least punctual weekday; weekends recover. */
const EMPIRICAL_DOW_MULTIPLIER: readonly number[] = [
  1.0, // Mon
  1.0, // Tue
  0.99, // Wed
  0.98, // Thu
  0.95, // Fri
  1.03, // Sat
  1.02, // Sun
];

// ---------------------------------------------------------------------------
// Leg matching against punctuality.lines
// ---------------------------------------------------------------------------

const LONG_DISTANCE_MODES = new Set(['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL']);

const REGIONAL_ELIGIBLE_MODES = new Set([
  'REGIONAL_RAIL',
  'REGIONAL_FAST_RAIL',
  'SUBURBAN',
  'METRO',
  'RAIL',
  'TRANSIT',
]);

/** Platforms lie this close to their station; neighbouring stations lie further. */
const STATION_RADIUS_KM = 0.5;

/**
 * The long-distance delay record's name for the station a leg stops at, found
 * by position because feeds spell one station too many ways to match by name.
 */
export function longDistanceStationAt({ lat, lon }: Pick<LegPlace, 'lat' | 'lon'>): string | null {
  const east = 111.32 * Math.cos((lat * Math.PI) / 180);
  let best: string | null = null;
  let bestKm = STATION_RADIUS_KM;
  for (const [name, at] of Object.entries(longDistanceStations)) {
    const km = Math.hypot((at[0] - lon) * east, (at[1] - lat) * 111.32);
    if (km <= bestKm) {
      best = name;
      bestKm = km;
    }
  }
  return best;
}

interface ScoredLine {
  id: string;
  mode: string;
  ref: string;
}

interface LineEntry extends ScoredLine {
  /** Null while the line is known to be scored but its score is not loaded. */
  score: LineScore | null;
}

type LoadedEntry = LineEntry & { score: LineScore };

/**
 * A match is the *only* line that fits, so it cannot be told from the candidates
 * that happen to be loaded: with one missing there is no answer.
 */
const allLoaded = (entries: LineEntry[]): entries is LoadedEntry[] =>
  entries.every((e) => e.score !== null);

/** What has to be loaded before these journeys can be assessed. */
export function scoresNeeded(
  itineraries: readonly Itinerary[],
  punctuality: PunctualityFile,
): { lines: string[]; longDistance: boolean } {
  const legs = itineraries.flatMap((it) => it.legs).filter((leg) => leg.transit);
  const refs = new Set(
    legs
      .filter((leg) => REGIONAL_ELIGIBLE_MODES.has(leg.mode))
      .map((leg) => normaliseLineRef(leg.line)),
  );
  return {
    lines: scoredLines(punctuality)
      .filter(({ mode, ref }) => mode !== 'longdistance' && ref && refs.has(ref))
      .map(({ id }) => id),
    longDistance: legs.some((leg) => LONG_DISTANCE_MODES.has(leg.mode)),
  };
}

/**
 * Whether a score this journey needs is not loaded. Assessed without it, the
 * leg would pass for one nobody measures and the rest for the whole journey.
 */
export function scoresMissing(itinerary: Itinerary, punctuality: PunctualityFile): boolean {
  const needed = scoresNeeded([itinerary], punctuality);
  const missing = (id: string) => !Object.hasOwn(punctuality.lines, id);
  return (
    needed.lines.some(missing) ||
    (needed.longDistance &&
      scoredLines(punctuality).some(({ id, mode }) => mode === 'longdistance' && missing(id)))
  );
}

interface MatchedLine {
  lineIds: string[];
  score: LineScore;
  fromStation: string | null;
  toStation: string | null;
  matchSource: MatchSource;
}

function scoredLines(punctuality: PunctualityFile): ScoredLine[] {
  return Object.keys(punctuality.counts ?? punctuality.lines).map((id) => {
    const parts = id.split('|');
    return { id, mode: parts[0] ?? '', ref: normaliseLineRef(parts[2] ?? '') };
  });
}

function parseEntries(punctuality: PunctualityFile): LineEntry[] {
  return scoredLines(punctuality).map((line) => ({
    ...line,
    score: punctuality.lines[line.id] ?? null,
  }));
}

function weightedStationScore(scores: StationScore[]): StationScore {
  const n = scores.reduce((sum, s) => sum + s.n, 0);
  if (!n) return { onTime: 0, median: 0, p90: 0, n: 0 };
  return {
    onTime: round(scores.reduce((sum, s) => sum + s.onTime * s.n, 0) / n, 3),
    median: Math.round(scores.reduce((sum, s) => sum + s.median * s.n, 0) / n),
    p90: Math.round(scores.reduce((sum, s) => sum + s.p90 * s.n, 0) / n),
    n,
  };
}

function buildCompositeLongDistance(
  candidates: { entry: LoadedEntry; fromKey: string; toKey: string }[],
  fromName: string,
  toName: string,
  edges: number[],
  threshold: number,
): MatchedLine {
  const histLen = Math.max(edges.length, ...candidates.map((c) => c.entry.score.hist.length));
  const hist = new Array<number>(histLen).fill(0);
  let totalN = 0;

  const fromScores: StationScore[] = [];
  const toScores: StationScore[] = [];

  for (const { entry, fromKey, toKey } of candidates) {
    totalN += entry.score.aggregate.n;
    for (let i = 0; i < entry.score.hist.length; i++) {
      hist[i] += entry.score.hist[i];
    }
    const fs = entry.score.stations[fromKey];
    if (fs) fromScores.push(fs);
    const ts = entry.score.stations[toKey];
    if (ts) toScores.push(ts);
  }

  const ran = hist.reduce((a, b) => a + b, 0);
  let onTimeCount = 0;
  for (let i = 0; i < hist.length && i < edges.length; i++) {
    if (edges[i] < threshold) onTimeCount += hist[i];
  }

  const cancelled = Math.max(0, totalN - ran);
  const stations: Record<string, StationScore> = {};
  if (fromScores.length) stations[fromName] = weightedStationScore(fromScores);
  if (toScores.length) stations[toName] = weightedStationScore(toScores);

  // Merge optional temporal breakdowns across matched lines by sample weight.
  const todBuckets = new Map<TimeOfDayBand, StationScore[]>();
  const dowBuckets = new Map<string, StationScore[]>();
  for (const { entry } of candidates) {
    if (entry.score.byTimeOfDay) {
      for (const [band, s] of Object.entries(entry.score.byTimeOfDay) as [
        TimeOfDayBand,
        StationScore,
      ][]) {
        const list = todBuckets.get(band);
        if (list) list.push(s);
        else todBuckets.set(band, [s]);
      }
    }
    if (entry.score.byDayOfWeek) {
      for (const [dow, s] of Object.entries(entry.score.byDayOfWeek)) {
        const list = dowBuckets.get(dow);
        if (list) list.push(s);
        else dowBuckets.set(dow, [s]);
      }
    }
  }

  const byTimeOfDay: Partial<Record<TimeOfDayBand, StationScore>> = {};
  for (const [band, list] of todBuckets) byTimeOfDay[band] = weightedStationScore(list);
  const byDayOfWeek: Record<string, StationScore> = {};
  for (const [dow, list] of dowBuckets) byDayOfWeek[dow] = weightedStationScore(list);

  const composite: LineScore = {
    aggregate: {
      onTime: ran > 0 ? round(onTimeCount / ran, 3) : 0,
      median: histogramQuantile(hist, 0.5, edges),
      p90: histogramQuantile(hist, 0.9, edges),
      n: totalN,
      cancelRate: totalN > 0 ? round(cancelled / totalN, 4) : 0,
    },
    hist,
    stations,
    ...(todBuckets.size > 0 ? { byTimeOfDay } : {}),
    ...(dowBuckets.size > 0 ? { byDayOfWeek } : {}),
  };

  return {
    lineIds: candidates.map((c) => c.entry.id),
    score: composite,
    fromStation: fromScores.length ? fromName : null,
    toStation: toScores.length ? toName : null,
    matchSource: 'corridor',
  };
}

function matchByRefAndStations(
  entries: LineEntry[],
  normRef: string,
  fromName: string,
  toName: string,
): MatchedLine | null {
  if (!normRef) return null;
  const refMatches = entries.filter((e) => e.ref === normRef);
  if (!refMatches.length || !allLoaded(refMatches)) return null;

  const both: { entry: LoadedEntry; fromKey: string; toKey: string }[] = [];
  const either: { entry: LoadedEntry; fromKey: string | null; toKey: string | null }[] = [];

  for (const entry of refMatches) {
    const fromKey = fromName ? (stationScoreName(entry.score, fromName) ?? null) : null;
    const toKey = toName ? (stationScoreName(entry.score, toName) ?? null) : null;
    if (fromKey && toKey) {
      both.push({ entry, fromKey, toKey });
    } else if (fromKey || toKey) {
      either.push({ entry, fromKey, toKey });
    }
  }

  if (both.length === 1) {
    const { entry, fromKey, toKey } = both[0];
    return {
      lineIds: [entry.id],
      score: entry.score,
      fromStation: fromKey,
      toStation: toKey,
      matchSource: 'line',
    };
  }
  if (both.length > 1) return null;

  if (either.length === 1) {
    const { entry, fromKey, toKey } = either[0];
    return {
      lineIds: [entry.id],
      score: entry.score,
      fromStation: fromKey,
      toStation: toKey,
      matchSource: 'line',
    };
  }
  return null;
}

function matchLeg(
  leg: Leg,
  entries: LineEntry[],
  edges: number[],
  threshold: number,
): MatchedLine | null {
  const normRef = normaliseLineRef(leg.line);
  let fromName = leg.from.name.trim();
  let toName = leg.to.name.trim();

  if (LONG_DISTANCE_MODES.has(leg.mode)) {
    fromName = longDistanceStationAt(leg.from) ?? fromName;
    toName = longDistanceStationAt(leg.to) ?? toName;
    const ldEntries = entries.filter((e) => e.mode === 'longdistance');
    if (!allLoaded(ldEntries)) return null;
    const direct = matchByRefAndStations(ldEntries, normRef, fromName, toName);
    if (direct) return direct;

    // Fallback: MOTIS often returns train numbers (e.g. "ICE 545", "IC 2035")
    // rather than line refs ("ice 12", "ic 56"). Match long-distance lines
    // serving BOTH origin and destination stations.
    if (!fromName || !toName) return null;
    const pairMatches: { entry: LoadedEntry; fromKey: string; toKey: string }[] = [];
    for (const entry of ldEntries) {
      const fromKey = stationScoreName(entry.score, fromName);
      const toKey = stationScoreName(entry.score, toName);
      if (fromKey && toKey) pairMatches.push({ entry, fromKey, toKey });
    }
    if (!pairMatches.length) return null;
    if (pairMatches.length === 1) {
      const { entry, fromKey, toKey } = pairMatches[0];
      return {
        lineIds: [entry.id],
        score: entry.score,
        fromStation: fromKey,
        toStation: toKey,
        matchSource: 'corridor',
      };
    }
    return buildCompositeLongDistance(pairMatches, fromName, toName, edges, threshold);
  }

  if (!REGIONAL_ELIGIBLE_MODES.has(leg.mode)) return null;
  const nonLdEntries = entries.filter((e) => e.mode !== 'longdistance');
  return matchByRefAndStations(nonLdEntries, normRef, fromName, toName);
}

// ---------------------------------------------------------------------------
// Histogram & statistical helpers
// ---------------------------------------------------------------------------

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Smoothly rescale an empirical delay histogram so its share below `threshold`
 * equals `targetOnTime`, preserving both the zero-inflated on-time shape and
 * the empirical right-tail shape.
 */
function adjustHistogram(
  hist: readonly number[],
  edges: readonly number[],
  threshold: number,
  targetOnTime: number,
): number[] {
  const ran = hist.reduce((a, b) => a + b, 0);
  if (ran <= 0) return [...hist];

  let onTimeMass = 0;
  for (let i = 0; i < hist.length && i < edges.length; i++) {
    if (edges[i] < threshold) onTimeMass += hist[i];
  }
  const lateMass = ran - onTimeMass;
  const baseOnTime = onTimeMass / ran;

  if (Math.abs(targetOnTime - baseOnTime) < 1e-6) return [...hist];

  const out = new Array<number>(hist.length).fill(0);
  if (onTimeMass > 0 && lateMass > 0) {
    const onTimeScale = (targetOnTime * ran) / onTimeMass;
    const lateScale = ((1 - targetOnTime) * ran) / lateMass;
    for (let i = 0; i < hist.length; i++) {
      out[i] = edges[i] < threshold ? hist[i] * onTimeScale : hist[i] * lateScale;
    }
    return out;
  }

  if (lateMass === 0) {
    // All observed departures were on time; shift (1 - targetOnTime) to the first late bucket.
    const lateIdx = edges.findIndex((e) => e >= threshold);
    for (let i = 0; i < hist.length; i++) {
      out[i] = edges[i] < threshold ? hist[i] * targetOnTime : 0;
    }
    if (lateIdx >= 0 && lateIdx < out.length) {
      out[lateIdx] += (1 - targetOnTime) * ran;
    }
    return out;
  }

  // onTimeMass === 0: all observed departures were late; shift targetOnTime to the last on-time bucket.
  let onTimeIdx = 0;
  for (let i = 0; i < edges.length; i++) {
    if (edges[i] < threshold) onTimeIdx = i;
  }
  for (let i = 0; i < hist.length; i++) {
    out[i] = edges[i] >= threshold ? hist[i] * (1 - targetOnTime) : 0;
  }
  if (onTimeIdx < out.length) {
    out[onTimeIdx] += targetOnTime * ran;
  }
  return out;
}

/**
 * Empirical CDF `P(delay <= slackMinutes)` from a bucketed delay histogram.
 * Uses exact 1-minute buckets up to 20 min and linear interpolation inside
 * coarse tail buckets (`21-30`, `31-45`, `46-60`, `61-90`, `91+`).
 */
function empiricalCdf(
  hist: readonly number[],
  edges: readonly number[],
  slackMinutes: number,
): number {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;

  const slack = Math.floor(slackMinutes);
  let cum = 0;
  const len = Math.min(hist.length, edges.length);

  for (let i = 0; i < len; i++) {
    const count = hist[i];
    if (count <= 0) continue;
    const lo = edges[i];
    if (slack < lo) break;

    if (i + 1 < edges.length) {
      const nextLo = edges[i + 1];
      const width = nextLo - lo;
      const hi = nextLo - 1;
      if (width <= 1 || slack >= hi) {
        cum += count;
      } else {
        // Linear interpolation across integer minutes lo..hi (width minutes).
        const frac = clamp((slack - lo + 1) / width, 0, 1);
        cum += count * frac;
      }
    } else {
      // Open-ended top bucket (e.g. 91+): conservative linear spread over 60 min above floor.
      const frac = clamp((slack - lo + 1) / 60, 0, 1);
      cum += count * frac;
    }
  }

  return clamp(cum / total, 0, 1);
}

const LIVE_TRANSFER_MAX_AGE = 2 * 60_000;
const LIVE_TRANSFER_HORIZON = 60 * 60_000;

/** Spare minutes implied by the two latest endpoint reports. This is a timing
 * scenario, separate from the historical probability of making the change. */
export function forecastTransferMargin(
  change: Interchange,
  readAt: Date,
  now: Date,
): number | null {
  const age = +now - +readAt;
  const { arrival, departure } = change;
  if (
    !Number.isFinite(age) ||
    age < 0 ||
    age > LIVE_TRANSFER_MAX_AGE ||
    arrival.cancelled ||
    departure.cancelled ||
    departure.departureObserved ||
    !arrival.timeReported ||
    !departure.timeReported ||
    !arrival.actual ||
    !departure.actual
  ) {
    return null;
  }
  const arrives = +arrival.actual;
  const departs = +departure.actual;
  if (
    arrives < +now - LIVE_TRANSFER_MAX_AGE ||
    departs < +now ||
    Math.max(arrives, departs) > +now + LIVE_TRANSFER_HORIZON
  )
    return null;
  const margin = (departs - arrives - (change.walkingSeconds || 60) * 1000) / 60_000;
  return Number.isFinite(margin) ? margin : null;
}

interface TransferTimingHistory {
  hist: number[];
  cancelRate: number;
}

const MIN_TRANSFER_STATION_SAMPLES = 100;
const MIN_TRANSFER_LINE_SAMPLES = 200;

function transferTimingHistory(
  state: ScoredLegState | undefined,
  side: 'from' | 'to',
  punctuality: PunctualityFile,
  scheduled: Date,
): TransferTimingHistory | null {
  if (!state) return null;
  const { score, fromStation, toStation, lineIds } = state.matched;
  const key = side === 'from' ? fromStation : toStation;
  const station = key ? score.stations[key] : undefined;
  const { hist, aggregate } = score;
  if (
    !station ||
    station.n < MIN_TRANSFER_STATION_SAMPLES ||
    aggregate.n < MIN_TRANSFER_LINE_SAMPLES ||
    lineIds.some((id) => punctuality.lines[id]?.sampled) ||
    hist.length !== punctuality.bucketEdges.length ||
    hist.reduce((sum, count) => sum + count, 0) <= 0
  )
    return null;

  // Published station scores are departures. At the incoming stop we use them
  // as a proxy for arrival, with the line's delay distribution and cancellations.
  const { tod, dow } = punctualityPeriod(scheduled);
  const temporal = computeTemporalAdjustment(score, punctuality, tod, dow);
  const onTime = computeTargetOnTime(station.onTime, temporal.todRatio * temporal.dowRatio);
  return {
    hist: adjustHistogram(hist, punctuality.bucketEdges, punctuality.onTimeThresholdMin, onTime),
    cancelRate: aggregate.cancelRate,
  };
}

/** Integrate over possible onward departure delays, conditional on both services running. */
function catchFromHistory(
  incoming: TransferTimingHistory,
  onward: TransferTimingHistory,
  edges: readonly number[],
  slack: number,
): number {
  let catchMass = 0;
  let departures = 0;
  for (const [index, count] of onward.hist.entries()) {
    if (count <= 0) continue;
    const start = edges[index];
    const end = edges[index + 1] ?? start + 60;
    const perMinute = count / (end - start);
    for (let delay = start; delay < end; delay++) {
      catchMass += perMinute * empiricalCdf(incoming.hist, edges, slack + delay);
    }
    departures += count;
  }
  return ((1 - incoming.cancelRate) * (1 - onward.cancelRate) * catchMass) / departures;
}

const BAND_KEYS: readonly Band['key'][] = ['punctual', 'slight', 'late', 'severe', 'cancelled'];

function bandsFromHistogram(
  hist: readonly number[],
  edges: readonly number[],
  threshold: number,
  cancelRate: number,
): Band[] {
  const ran = hist.reduce((a, b) => a + b, 0);
  if (ran <= 0 && cancelRate <= 0) return [];
  const ranShare = clamp(1 - cancelRate, 0, 1);

  const shareOf = (from: number, to: number): number => {
    if (ran <= 0) return 0;
    let sum = 0;
    for (let i = 0; i < hist.length && i < edges.length; i++) {
      if (edges[i] >= from && edges[i] < to) sum += hist[i];
    }
    return (sum / ran) * ranShare;
  };

  const all: Band[] = [
    { key: 'punctual', share: shareOf(0, 1) },
    { key: 'slight', share: shareOf(1, threshold) },
    { key: 'late', share: shareOf(threshold, 16) },
    { key: 'severe', share: shareOf(16, Infinity) },
    { key: 'cancelled', share: clamp(cancelRate, 0, 1) },
  ];
  return all.filter((b) => b.share > 0);
}

// ---------------------------------------------------------------------------
// Temporal & station ratio computation
// ---------------------------------------------------------------------------

function meanOnTimeOfRecord(record: Record<string, StationScore | undefined> | undefined): number {
  if (!record) return 0;
  let weighted = 0;
  let totalN = 0;
  for (const s of Object.values(record)) {
    if (!s || s.n <= 0) continue;
    weighted += s.onTime * s.n;
    totalN += s.n;
  }
  return totalN > 0 ? weighted / totalN : 0;
}

interface TemporalAdjustment {
  todRatio: number;
  dowRatio: number;
  source: TemporalSource;
}

function computeTemporalAdjustment(
  score: LineScore,
  punctuality: PunctualityFile,
  tod: TimeOfDayBand,
  dow: number,
): TemporalAdjustment {
  let measured = false;

  // Time-of-day ratio: prefer line-level measured -> network-level measured -> empirical fallback.
  let todRatio = EMPIRICAL_TOD_MULTIPLIER[tod];
  const lineTod = score.byTimeOfDay?.[tod];
  if (lineTod && score.aggregate.onTime > 0) {
    todRatio = lineTod.onTime / score.aggregate.onTime;
    measured = true;
  } else {
    const netTod = punctuality.byTimeOfDay?.[tod];
    const netBase = meanOnTimeOfRecord(punctuality.byTimeOfDay);
    if (netTod && netBase > 0) {
      todRatio = netTod.onTime / netBase;
      measured = true;
    }
  }

  // Day-of-week ratio: prefer line-level measured -> network-level measured -> empirical fallback.
  let dowRatio = EMPIRICAL_DOW_MULTIPLIER[dow] ?? 1;
  const dowKey = String(dow);
  const lineDow = score.byDayOfWeek?.[dowKey];
  if (lineDow && score.aggregate.onTime > 0) {
    dowRatio = lineDow.onTime / score.aggregate.onTime;
    measured = true;
  } else {
    const netDow = punctuality.byDayOfWeek?.[dowKey];
    const netBase = meanOnTimeOfRecord(punctuality.byDayOfWeek);
    if (netDow && netBase > 0) {
      dowRatio = netDow.onTime / netBase;
      measured = true;
    }
  }

  return {
    todRatio: clamp(todRatio, 0.7, 1.25),
    dowRatio: clamp(dowRatio, 0.75, 1.2),
    source: measured ? 'measured' : 'adjusted',
  };
}

function computeTargetOnTime(baseOnTime: number, ratio: number): number {
  if (baseOnTime <= 0) return 0;
  const clampedRatio = clamp(ratio, 0.5, 1.35);
  if (baseOnTime >= 1 && clampedRatio >= 1) return 1;
  return clamp(baseOnTime * clampedRatio, 0.01, 0.999);
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

interface ScoredLegState {
  reliability: LegReliability;
  matched: MatchedLine;
  adjustedHist: number[];
}

export function assessItineraryReliability(
  itinerary: Itinerary,
  punctuality: PunctualityFile,
): JourneyReliability {
  const view = journeyView(itinerary);
  const edges = punctuality.bucketEdges;
  const threshold = punctuality.onTimeThresholdMin;
  const entries = parseEntries(punctuality);

  const legReliabilities: LegReliability[] = [];
  const scoredByIndex = new Map<number, ScoredLegState>();

  for (const jLeg of view.legs) {
    if (!jLeg.leg.transit || jLeg.number === null) continue;
    const leg = jLeg.leg;
    const depTime = leg.from.scheduled ?? leg.from.actual ?? itinerary.start;
    const { tod, dow } = Number.isNaN(depTime.getTime())
      ? { tod: 'midday' as const, dow: 0 }
      : punctualityPeriod(depTime);

    const matched = matchLeg(leg, entries, edges, threshold);
    if (!matched) {
      legReliabilities.push({
        legIndex: jLeg.index,
        transitNumber: jLeg.number,
        line: leg.line,
        mode: leg.mode,
        matchedLineId: null,
        matchedLineIds: [],
        fromStation: null,
        toStation: null,
        scored: false,
        onTime: null,
        median: null,
        p90: null,
        cancelRate: null,
        n: null,
        bands: [],
        timeOfDay: tod,
        dayOfWeek: dow,
        temporalSource: null,
        matchSource: null,
      });
      continue;
    }

    const { score, fromStation, toStation, lineIds } = matched;
    const baseOnTime = score.aggregate.onTime;

    // Station adjustment ratio for the leg overall (average of departure & arrival when both exist).
    const fromScore = fromStation ? score.stations[fromStation] : undefined;
    const toScore = toStation ? score.stations[toStation] : undefined;
    let stationRatio = 1;
    if (baseOnTime > 0) {
      if (fromScore && toScore) {
        stationRatio = (fromScore.onTime + toScore.onTime) / 2 / baseOnTime;
      } else if (fromScore) {
        stationRatio = fromScore.onTime / baseOnTime;
      } else if (toScore) {
        stationRatio = toScore.onTime / baseOnTime;
      }
    }

    const temporal = computeTemporalAdjustment(score, punctuality, tod, dow);
    const targetOnTime = computeTargetOnTime(
      baseOnTime,
      stationRatio * temporal.todRatio * temporal.dowRatio,
    );
    const adjustedHist = adjustHistogram(score.hist, edges, threshold, targetOnTime);
    const cancelRate = score.aggregate.cancelRate;

    const reliability: LegReliability = {
      legIndex: jLeg.index,
      transitNumber: jLeg.number,
      line: leg.line,
      mode: leg.mode,
      matchedLineId: lineIds[0] ?? null,
      matchedLineIds: lineIds,
      fromStation,
      toStation,
      scored: true,
      onTime: round(targetOnTime, 3),
      median: histogramQuantile(adjustedHist, 0.5, edges),
      p90: histogramQuantile(adjustedHist, 0.9, edges),
      cancelRate,
      n: score.aggregate.n,
      bands: bandsFromHistogram(adjustedHist, edges, threshold, cancelRate),
      timeOfDay: tod,
      dayOfWeek: dow,
      temporalSource: temporal.source,
      matchSource: matched.matchSource,
    };

    legReliabilities.push(reliability);
    scoredByIndex.set(jLeg.index, {
      reliability,
      matched,
      adjustedHist,
    });
  }

  // Per-interchange transfer catch probabilities.
  const transfers: TransferReliability[] = view.interchanges.map((change) => {
    const arrTime = change.arrival.scheduled;
    const depTime = change.departure.scheduled;
    const window = arrTime && depTime ? (+depTime - +arrTime) / 60_000 : NaN;
    const walkMinutes = change.walkingSeconds > 0 ? change.walkingSeconds / 60 : 1;
    const slack = window - walkMinutes;
    const transfer = {
      number: change.number,
      arrivalLegIndex: change.arrivalIndex,
      departureLegIndex: change.departureIndex,
      station: change.label,
      transferMinutes: round(Math.max(0, window || 0), 1),
      walkMinutes: round(walkMinutes, 1),
      slackMinutes: round(Math.max(0, slack || 0), 1),
    };
    if (
      itinerary.legs[change.arrivalIndex].cancelled ||
      itinerary.legs[change.departureIndex].cancelled ||
      change.arrival.cancelled ||
      change.departure.cancelled
    ) {
      return { ...transfer, catchProbability: 0, risk: 'risky' };
    }
    if (!arrTime || !depTime || !Number.isFinite(slack)) {
      return { ...transfer, catchProbability: null, risk: 'unknown' };
    }
    // A scheduled window shorter than the routed walk is already unusable.
    if (slack < 0) return { ...transfer, catchProbability: 0, risk: 'risky' };

    const incoming = transferTimingHistory(
      scoredByIndex.get(change.arrivalIndex),
      'to',
      punctuality,
      arrTime,
    );
    const onward = transferTimingHistory(
      scoredByIndex.get(change.departureIndex),
      'from',
      punctuality,
      depTime,
    );
    if (!incoming || !onward) return { ...transfer, catchProbability: null, risk: 'unknown' };
    const catchProb = round(clamp(catchFromHistory(incoming, onward, edges, slack), 0, 1), 3);
    const risk: TransferRisk =
      catchProb >= 0.85 ? 'comfortable' : catchProb >= 0.65 ? 'tight' : 'risky';

    return {
      ...transfer,
      catchProbability: catchProb,
      risk,
    };
  });

  // Overall connection reliability.
  const scoredStates = [...scoredByIndex.values()];
  const scoredLegs = scoredStates.length;
  const totalTransitLegs = legReliabilities.length;
  const scoredTransferProbs = transfers
    .map((t) => t.catchProbability)
    .filter((p): p is number => p !== null);
  const scoredTransfers = scoredTransferProbs.length;
  const totalTransfers = transfers.length;

  // Adjacent connections share services, and disruptions can affect several legs.
  // The intersection is bounded by the union bound and the smallest marginal.
  const allTransfersCatchRange =
    totalTransfers > 0 && scoredTransfers === totalTransfers
      ? {
          lower: round(
            Math.max(0, scoredTransferProbs.reduce((sum, p) => sum + p, 0) - (totalTransfers - 1)),
            3,
          ),
          upper: Math.min(...scoredTransferProbs),
        }
      : null;

  let overall: OverallReliability;
  if (scoredLegs === 0) {
    overall = {
      onTime: null,
      allTransfersCatchRange,
      bands: [],
      median: null,
      p90: null,
      cancelRate: null,
    };
  } else if (totalTransitLegs === 1) {
    const only = scoredStates[0].reliability;
    overall = {
      onTime: only.onTime,
      allTransfersCatchRange,
      bands: only.bands,
      median: only.median,
      p90: only.p90,
      cancelRate: only.cancelRate,
    };
  } else {
    // Equal-weighted combination of normalised leg histograms and bands across scored legs.
    const combinedHist = new Array<number>(edges.length).fill(0);
    for (const s of scoredStates) {
      const ran = s.adjustedHist.reduce((a, b) => a + b, 0);
      if (ran <= 0) continue;
      for (let i = 0; i < edges.length && i < s.adjustedHist.length; i++) {
        combinedHist[i] += s.adjustedHist[i] / ran;
      }
    }

    const bandTotals = new Map<Band['key'], number>();
    for (const s of scoredStates) {
      for (const b of s.reliability.bands) {
        bandTotals.set(b.key, (bandTotals.get(b.key) ?? 0) + b.share / scoredLegs);
      }
    }
    const overallBands: Band[] = BAND_KEYS.map((key) => ({
      key,
      share: bandTotals.get(key) ?? 0,
    })).filter((b) => b.share > 0);

    overall = {
      onTime: null,
      allTransfersCatchRange,
      bands: overallBands,
      median: histogramQuantile(combinedHist, 0.5, edges),
      p90: histogramQuantile(combinedHist, 0.9, edges),
      cancelRate: null,
    };
  }

  return {
    legs: legReliabilities,
    transfers,
    overall,
    scoredLegs,
    totalTransitLegs,
    scoredTransfers,
    totalTransfers,
  };
}

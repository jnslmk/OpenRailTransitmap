/**
 * The seam through which the app reads punctuality scores, the same way
 * live.ts is the seam for live departures.
 *
 * Unlike departures, this is not live: the scores are a static file built by
 * pipeline/punctuality.ts from Deutsche Bahn's published delay record and
 * shipped next to lines.json. The map can load independently of the scores.
 */
import departureSamples from '../data/punctuality-samples.json' with { type: 'json' };

export type TimeOfDayBand = 'night' | 'morning' | 'midday' | 'afternoon' | 'evening';

export interface StationScore {
  /** Share of departures that ran less than `onTimeThresholdMin` late, 0..1. */
  onTime: number;
  /** Median delay in whole minutes - what an ordinary trip looks like. */
  median: number;
  /** 90th percentile: one departure in ten is at least this late. */
  p90: number;
  /** Scheduled departures observed, cancellations included. */
  n: number;
}

export interface LineScore {
  aggregate: StationScore & { cancelRate: number };
  /** Counts per `bucketEdges` bucket, over the departures that ran. */
  hist: number[];
  stations: Record<string, StationScore>;
  /** Optional Berlin-local time-of-day breakdown (keys: night/morning/midday/afternoon/evening). */
  byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
  /** Optional Berlin-local day-of-week breakdown (keys: '0'..'6' where 0=Mon..6=Sun). */
  byDayOfWeek?: Record<string, StationScore>;
  /** Set on scores built from sampled live predictions, with their own window. */
  sampled?: PunctualityFile['window'];
}

/** Short, incomplete snapshots used only in the line inspector. */
export interface DepartureSample {
  source: 'flixbus' | 'gtfs.de';
  from: string;
  to: string;
  thresholdMin: number;
  predicted: number;
  onTime: number;
  scheduled?: number;
  median: number;
  p90: number;
}

export interface PunctualityFile {
  generated: string;
  source: string;
  attribution: string;
  window: { from: string; to: string; months: number };
  onTimeThresholdMin: number;
  /** Lower bound of each histogram bucket; the last one is open-ended. */
  bucketEdges: number[];
  lines: Record<string, LineScore>;
  /** Optional network-wide Berlin-local time-of-day breakdown. */
  byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
  /** Optional network-wide Berlin-local day-of-week breakdown (keys: '0'..'6', 0=Mon..6=Sun). */
  byDayOfWeek?: Record<string, StationScore>;
}

let pending: Promise<PunctualityFile | null> | null = null;

/**
 * Share one request across the list and inspector. Only an explicit retry
 * should repeat a failed fetch, not every map movement or line selection.
 */
export function loadPunctuality(base: string, retry = false): Promise<PunctualityFile | null> {
  if (retry) pending = null;
  pending ??= Promise.all([
    fetchScores(`${base}punctuality.json`),
    fetchScores(`${base}punctuality-local.json`),
  ]).then(([recorded, sampled]) => recorded && withSampled(recorded, sampled));
  return pending;
}

function fetchScores(url: string): Promise<PunctualityFile | null> {
  return fetch(url, { signal: AbortSignal.timeout(15000) })
    .then((r) => (r.ok ? (r.json() as Promise<PunctualityFile>) : null))
    .then((file) => (file?.lines && file.window && Array.isArray(file.bucketEdges) ? file : null))
    .catch(() => null);
}

const samples = departureSamples as Readonly<Record<string, DepartureSample>>;

export function lineDepartureSample(lineId: string): DepartureSample | null {
  return Object.hasOwn(samples, lineId) ? samples[lineId] : null;
}

/**
 * Add the lines only the sampled predictions cover. A recorded score always
 * wins, and buckets or a threshold that differ cannot be read side by side.
 */
export function withSampled(
  recorded: PunctualityFile,
  sampled: PunctualityFile | null,
): PunctualityFile {
  if (
    !sampled ||
    sampled.onTimeThresholdMin !== recorded.onTimeThresholdMin ||
    sampled.bucketEdges.join() !== recorded.bucketEdges.join()
  ) {
    return recorded;
  }
  const lines = { ...recorded.lines };
  for (const [id, score] of Object.entries(sampled.lines)) {
    if (!Object.hasOwn(lines, id)) lines[id] = { ...score, sampled: sampled.window };
  }
  return { ...recorded, lines };
}

/**
 * Look up a line's punctuality score. Tries the exact line id first; for
 * long-distance lines (whose OSM `network` is omitted from the canonical id),
 * falls back to matching `longdistance|*|<ref>` in pre-built punctuality files.
 */
export function lineScore(
  file: PunctualityFile | null | undefined,
  lineId: string,
): LineScore | null {
  if (!file) return null;
  if (Object.hasOwn(file.lines, lineId)) return file.lines[lineId];
  if (lineId.startsWith('longdistance|')) {
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
    const wantRef = norm(lineId.split('|')[2] ?? '');
    if (!wantRef) return null;
    let best: LineScore | null = null;
    for (const [k, score] of Object.entries(file.lines)) {
      if (!k.startsWith('longdistance|')) continue;
      if (norm(k.split('|')[2] ?? '') !== wantRef) continue;
      if (!best || score.aggregate.n > best.aggregate.n) best = score;
    }
    return best;
  }
  return null;
}

/** DB usually abbreviates the full OSM station name. Never infer a partial match. */
export function stationScoreName(score: LineScore, name: string): string | undefined {
  if (Object.hasOwn(score.stations, name)) return name;
  const key = (n: string) =>
    n
      .trim()
      .toLowerCase()
      .replace(/\bhauptbahnhof\b/g, 'hbf');
  const names = Object.keys(score.stations);
  const unique = (matches: string[]) => (matches.length === 1 ? matches[0] : undefined);
  const exact = names.filter((n) => key(n) === key(name));
  if (exact.length) return unique(exact);
  // Only remove platform/side descriptors, never geographic qualifiers.
  const parent = key(name)
    .replace(
      /(?:\s*\((?:tief|oben|s-bahn)\)|\s+(?:südseite|nordseite|westseite|ostseite|gleis\s+\S+))\s*$/i,
      '',
    )
    .trim();
  if (parent !== key(name)) {
    const parents = names.filter((n) => key(n) === parent);
    if (parents.length) return unique(parents);
  }
  // A city prefix is safe only when the complete suffix is unique. Generic
  // station words and town names must never stand in for a particular city.
  if (!parent.includes(' ') && !/^(?:hbf|bahnhof|neustadt)$/i.test(parent)) {
    return unique(names.filter((n) => key(n).endsWith(` ${parent}`)));
  }
  return undefined;
}

/** A line's stations, worst first - the order the breakdown is read in. */
export function worstFirst(score: LineScore): [string, StationScore][] {
  return Object.entries(score.stations).sort(
    ([an, a], [bn, b]) => a.onTime - b.onTime || b.n - a.n || an.localeCompare(bn, 'de'),
  );
}

export interface Band {
  key: 'punctual' | 'slight' | 'late' | 'severe' | 'cancelled';
  /** Share of all scheduled departures, 0..1. */
  share: number;
}

/**
 * The bands the summary bar draws, over *all* scheduled departures including
 * the cancelled ones - so the segments sum to the whole timetable and the bar
 * cannot quietly omit the trains that never ran.
 *
 * The headline instead divides by trains that ran. Use the histogram total
 * to recover the exact cancellation count, since cancelRate is rounded.
 */
export function bands(score: LineScore, edges: number[], threshold: number): Band[] {
  const scheduled = score.aggregate.n;
  if (!scheduled) return [];
  const sum = (from: number, to: number) =>
    score.hist.filter((_, i) => edges[i] >= from && edges[i] < to).reduce((a, b) => a + b, 0);
  const cancelled = scheduled - score.hist.reduce((total, count) => total + count, 0);
  const all: Band[] = [
    { key: 'punctual', share: sum(0, 1) / scheduled },
    { key: 'slight', share: sum(1, threshold) / scheduled },
    { key: 'late', share: sum(threshold, 16) / scheduled },
    { key: 'severe', share: sum(16, Infinity) / scheduled },
    { key: 'cancelled', share: cancelled / scheduled },
  ];
  return all.filter((b) => b.share > 0);
}

/**
 * A percentile for display. The histogram's top bucket is open-ended, so a
 * value sitting on its floor means "at least this, and we cannot say how much
 * more" - which has to read as `91+`, not as a precise 91.
 */
export function formatMinutes(value: number, edges: number[]): string {
  return value >= edges[edges.length - 1] ? `${value}+` : String(value);
}

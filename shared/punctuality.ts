/** Punctuality data written by the pipeline and read by the app. */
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
  /** The scores at hand. In the app these arrive line by line; see `loadScores`. */
  lines: Record<string, LineScore>;
  /**
   * Every scored line, with its number of observed departures, whether or not
   * its score has been loaded. Absent where `lines` is already complete.
   */
  counts?: Record<string, number>;
  /** Optional network-wide Berlin-local time-of-day breakdown. */
  byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
  /** Optional network-wide Berlin-local day-of-week breakdown (keys: '0'..'6', 0=Mon..6=Sun). */
  byDayOfWeek?: Record<string, StationScore>;
}

const BERLIN_TEMPORAL_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

/** Berlin-local time band and weekday (Monday = 0). */
export function punctualityPeriod(date: Date): { tod: TimeOfDayBand; dow: number } {
  const parts = BERLIN_TEMPORAL_FMT.formatToParts(date);
  let hour = 0;
  let dow = 0;
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'weekday') dow = WEEKDAY_INDEX[part.value] ?? 0;
  }
  if (hour < 6) return { tod: 'night', dow };
  if (hour < 10) return { tod: 'morning', dow };
  if (hour < 15) return { tod: 'midday', dow };
  if (hour < 20) return { tod: 'afternoon', dow };
  return { tod: 'evening', dow };
}

/**
 * Whole-minute percentile of a delay histogram, including fractional counts.
 * Interpolate uniformly between the first and last minute of a bucket.
 * The open-ended final bucket returns its lower bound.
 */
export function histogramQuantile(
  hist: readonly number[],
  p: number,
  edges: readonly number[],
): number {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  const target = p * total;
  let cum = 0;
  const len = Math.min(hist.length, edges.length);
  for (let i = 0; i < len; i++) {
    const next = cum + hist[i];
    if (next >= target) {
      const lo = edges[i];
      const hi = i + 1 < edges.length ? edges[i + 1] - 1 : lo;
      if (hi <= lo) return lo;
      return Math.round(lo + ((target - cum) / hist[i]) * (hi - lo));
    }
    cum = next;
  }
  return edges[edges.length - 1] ?? 0;
}

/**
 * The seam through which the app reads punctuality scores, the same way
 * live.ts is the seam for live departures.
 *
 * Unlike departures, this is not live: the scores are static files built by
 * pipeline/punctuality.ts from Deutsche Bahn's published delay record, and split
 * by pipeline/publish.ts into an index of what is scored and a file per line.
 * The map can load independently of the scores.
 */
import { lineFile } from '../shared/line-file.ts';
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

/** `punctuality/index.json`: everything but the scores themselves. */
export type PunctualityIndex = Omit<PunctualityFile, 'lines'> & { counts: Record<string, number> };

let pending: Promise<PunctualityFile | null> | null = null;

/**
 * Share one request across the list and inspector. Only an explicit retry
 * should repeat a failed fetch, not every map movement or line selection.
 */
export function loadPunctuality(base: string, retry = false): Promise<PunctualityFile | null> {
  if (retry) pending = null;
  pending ??= fetchJson(`${base}punctuality/index.json`).then((data) => {
    const index = data as PunctualityIndex | null;
    if (!index?.counts || !index.window || !Array.isArray(index.bucketEdges)) return null;
    return { ...index, lines: {} };
  });
  return pending;
}

/**
 * Fetch the index ahead of need. Nobody is there to retry a failure, so it is
 * forgotten and the first panel that wants a score asks again.
 */
export async function prefetchPunctuality(base: string): Promise<void> {
  const request = loadPunctuality(base);
  if ((await request) === null && pending === request) pending = null;
}

function fetchJson(url: string): Promise<unknown> {
  return fetch(url, { signal: AbortSignal.timeout(15000) })
    .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
    .catch(() => null);
}

/** Requests in progress, so that two panels wanting one line share its request. */
const loading = new WeakMap<PunctualityFile, Map<string, Promise<void>>>();

function once(file: PunctualityFile, key: string, load: () => Promise<void>): Promise<void> {
  let requests = loading.get(file);
  if (!requests) loading.set(file, (requests = new Map<string, Promise<void>>()));
  let request = requests.get(key);
  if (!request) {
    // Forgotten when done: what arrived is in `lines`, what failed may be retried.
    request = load().finally(() => requests.delete(key));
    requests.set(key, request);
  }
  return request;
}

/**
 * Load the scores of these lines into `file`. Lines without a score are
 * ignored; one that could not be loaded stays unloaded (`isScoreMissing`).
 */
export async function loadScores(
  base: string,
  file: PunctualityFile,
  lineIds: Iterable<string>,
): Promise<void> {
  const wanted = new Set<string>();
  for (const id of lineIds) {
    const scored = scoredLine(file, id);
    if (scored !== null && !Object.hasOwn(file.lines, scored)) wanted.add(scored);
  }
  await Promise.all(
    [...wanted].map((id) =>
      once(file, id, async () => {
        const data = (await fetchJson(`${base}punctuality/${lineFile(id)}`)) as {
          line: string;
          score: LineScore;
        } | null;
        if (data?.line === id && data.score) file.lines[id] = data.score;
      }),
    ),
  );
}

/** Load every long-distance score, which come in one file; see pipeline/publish.ts. */
export async function loadLongDistanceScores(base: string, file: PunctualityFile): Promise<void> {
  const complete = Object.keys(file.counts ?? {}).every(
    (id) => !id.startsWith('longdistance|') || Object.hasOwn(file.lines, id),
  );
  if (complete) return;
  await once(file, 'longdistance.json', async () => {
    const data = await fetchJson(`${base}punctuality/longdistance.json`);
    if (data) Object.assign(file.lines, data);
  });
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
 * The key a line is scored under, or null if it is not. The exact line id comes
 * first; for long-distance lines (whose OSM `network` is omitted from the
 * canonical id), falls back to matching `longdistance|*|<ref>` in pre-built
 * punctuality files.
 */
export function scoredLine(
  file: PunctualityFile | null | undefined,
  lineId: string,
): string | null {
  if (!file) return null;
  const scored: Record<string, unknown> = file.counts ?? file.lines;
  if (Object.hasOwn(scored, lineId)) return lineId;
  if (!lineId.startsWith('longdistance|')) return null;
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
  const wantRef = norm(lineId.split('|')[2] ?? '');
  if (!wantRef) return null;
  const count = (id: string) => file.counts?.[id] ?? file.lines[id].aggregate.n;
  let best: string | null = null;
  for (const id of Object.keys(scored)) {
    if (!id.startsWith('longdistance|') || norm(id.split('|')[2] ?? '') !== wantRef) continue;
    if (best === null || count(id) > count(best)) best = id;
  }
  return best;
}

/** A line's punctuality score: null if it has none, or none that is loaded. */
export function lineScore(
  file: PunctualityFile | null | undefined,
  lineId: string,
): LineScore | null {
  const id = scoredLine(file, lineId);
  return id === null ? null : (file!.lines[id] ?? null);
}

/** Whether a line has a score that is not loaded (yet, or because that failed). */
export function isScoreMissing(file: PunctualityFile | null | undefined, lineId: string): boolean {
  const id = scoredLine(file, lineId);
  return id !== null && !Object.hasOwn(file!.lines, id);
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

/**
 * Format an on-time share (0..1) as an integer percentage without ever
 * displaying 100% when any late departures were recorded.
 */
export function formatOnTimePercent(onTime: number): number {
  if (onTime >= 1) return 100;
  if (onTime <= 0) return 0;
  return Math.min(99, Math.round(onTime * 100));
}

/**
 * On-time share to a colour, ramped over 50%-100%. Lightness is calibrated so
 * every swatch across red -> amber -> green clears WCAG 1.4.11 (>= 3:1) against
 * both #ffffff panel surfaces and #f2f2f2 ground highlights.
 */
export function punctualityColour(onTime: number): string {
  const scaled = Math.min(1, Math.max(0, (onTime - 0.5) / 0.5));
  const hue = Math.round(scaled * 120); // 0 red -> 120 green
  const lightness = hue >= 45 && hue <= 95 ? 32 : 33;
  return `hsl(${hue} 72% ${lightness}%)`;
}

/**
 * Order a line's scored stations geographically along the corridor using a
 * nearest-neighbor chain seeded at the terminus named first in `lineName` (when
 * coordinates are available), falling back to German alphabetical order.
 */
export function routeOrder(
  score: LineScore,
  stops: readonly { name: string; at: [number, number] }[] = [],
  lineName = '',
): [string, StationScore][] {
  const entries = Object.entries(score.stations);
  if (entries.length <= 1) return entries;

  const coords = new Map<string, [number, number]>();
  for (const st of stops) {
    const matched = stationScoreName(score, st.name);
    if (matched && !coords.has(matched)) coords.set(matched, st.at);
  }

  if (coords.size < 2) {
    return entries.sort(([an], [bn]) => an.localeCompare(bn, 'de'));
  }

  const dist2 = (a: [number, number], b: [number, number]) => {
    const dx = (a[0] - b[0]) * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
    const dy = a[1] - b[1];
    return dx * dx + dy * dy;
  };

  const positioned = entries.filter(([name]) => coords.has(name));
  const unpositioned = entries
    .filter(([name]) => !coords.has(name))
    .sort(([an], [bn]) => an.localeCompare(bn, 'de'));

  // Pick a starting terminus: prefer the first endpoint named in `lineName`
  // (e.g. "Helmstedter Straße – Radeklint"), without splitting hyphenated stop names.
  const firstEnd = lineName.split(/(?:\s*[–—]\s*|\s+-\s+)/)[0]?.trim();
  let startName = firstEnd ? stationScoreName(score, firstEnd) : undefined;
  if (!startName || !coords.has(startName)) {
    startName = positioned.slice().sort(([an], [bn]) => {
      const a = coords.get(an)!;
      const b = coords.get(bn)!;
      return a[0] - b[0] || a[1] - b[1];
    })[0][0];
  }

  const remaining = new Map(positioned);
  const ordered: [string, StationScore][] = [];
  let currentName = startName;
  while (remaining.size) {
    const stScore = remaining.get(currentName);
    if (stScore) {
      ordered.push([currentName, stScore]);
      remaining.delete(currentName);
    }
    if (!remaining.size) break;
    const curAt = coords.get(currentName)!;
    let bestName = '';
    let bestDist = Infinity;
    for (const [candName] of remaining) {
      const d = dist2(curAt, coords.get(candName)!);
      if (d < bestDist) {
        bestDist = d;
        bestName = candName;
      }
    }
    if (!bestName) break;
    currentName = bestName;
  }

  return [...ordered, ...unpositioned];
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

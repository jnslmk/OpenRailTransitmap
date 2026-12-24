/**
 * Unplanned disruptions on the rail network, read live from the disruption
 * proxy (proxy/server.ts) and drawn over the map. See docs/disruptions.md.
 *
 * Unlike construction closures (src/closures.ts) these are not in the tiles: a
 * signal failure is often over within hours, so the build would be too late.
 */
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import type { Disruption, DisruptionFeed } from '../shared/disruptions.ts';
import { t } from './strings.ts';

export const DISRUPTIONS_URL =
  (import.meta.env?.VITE_DISRUPTIONS_URL as string | undefined) ??
  'https://rail-api.lemke.dev/disruptions';

/** The proxy asks DB no more often than this, so neither does the map. */
const POLL_MS = 60_000;
/** A reading older than this is said to be old. */
export const STALE_MS = 5 * 60_000;

export const DISRUPTION_SOURCE = 'disruptions';

export interface DisruptionReading {
  /** The last feed that arrived, or null if none has. */
  feed: DisruptionFeed | null;
  /** Whether the latest request failed. */
  failed: boolean;
}

let latest: { url: string; at: number; feed: Promise<DisruptionFeed> } | null = null;

/** What is disrupted now. The map and the planner share an answer for a minute. */
export function readDisruptions(url = DISRUPTIONS_URL): Promise<DisruptionFeed> {
  if (latest?.url === url && Date.now() - latest.at < POLL_MS) return latest.feed;
  const read = async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const body = (await res.json()) as DisruptionFeed;
    if (!Array.isArray(body.disruptions)) throw new Error('not a disruption feed');
    return body;
  };
  latest = { url, at: Date.now(), feed: read() };
  return latest.feed;
}

/** Poll while the overlay is on and the page is visible. `sync` after a change. */
export function watchDisruptions(
  enabled: () => boolean,
  onReading: (reading: DisruptionReading) => void,
  url = DISRUPTIONS_URL,
) {
  let feed: DisruptionFeed | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking = false;
  let asked = -Infinity;

  async function ask() {
    asking = true;
    asked = Date.now();
    let failed = false;
    try {
      feed = await readDisruptions(url);
    } catch {
      failed = true;
    }
    asking = false;
    onReading({ feed, failed });
    sync();
  }

  function sync() {
    clearTimeout(timer);
    if (asking || !enabled() || document.visibilityState === 'hidden') return;
    const wait = asked + POLL_MS - Date.now();
    if (wait <= 0) void ask();
    else timer = setTimeout(() => void ask(), wait);
  }

  document.addEventListener('visibilitychange', sync);
  return { sync };
}

export function disruptionFeatures(disruptions: Disruption[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: disruptions.flatMap((d) =>
      d.geometry.map((geometry) => ({
        type: 'Feature' as const,
        geometry,
        properties: { id: d.id },
      })),
    ),
  };
}

/** Whether any part of it is inside `[west, south, east, north]`. */
export function inBounds(d: Disruption, [w, s, e, n]: number[]): boolean {
  return d.geometry.some((g) =>
    (g.type === 'Point' ? [g.coordinates] : g.coordinates).some(
      ([lon, lat]) => lon >= w && lon <= e && lat >= s && lat <= n,
    ),
  );
}

/** `2026-12-23T10:44:02`, Berlin wall clock as DB states it, as `23 Dec, 10:44`. */
export function formatWallClock(value: string): string {
  const [date, time = ''] = value.split('T');
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return value;
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  return time ? `${day}, ${time.slice(0, 5)}` : day;
}

/** DB's category in English, or as it stands if it is a new one. */
export const disruptionCause = (d: Disruption): string =>
  t().disruptions.cause[d.cause] ?? (d.cause || t().disruptions.title);

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });

export function readingAge(feed: DisruptionFeed, failed: boolean): string {
  const s = t().disruptions;
  const time = clockTime(feed.fetchedAt);
  const stale = failed || Date.now() - Date.parse(feed.fetchedAt) > STALE_MS;
  return stale ? s.stale(time) : s.updated(time);
}

/**
 * Red with a white dash: a closure is black and yellow, and a solid colour on
 * this map means a line of some kind.
 */
const RED = '#c4122f';

const width = (scale: number): ExpressionSpecification => [
  'interpolate',
  ['linear'],
  ['zoom'],
  5,
  2.2 * scale,
  8,
  3.6 * scale,
  11,
  6 * scale,
  14,
  9 * scale,
];

const LINES: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const POINTS: ExpressionSpecification = ['==', ['geometry-type'], 'Point'];

export const disruptionLayers = (font: string[]): LayerSpecification[] => [
  {
    id: 'disruptions-line',
    type: 'line',
    source: DISRUPTION_SOURCE,
    filter: LINES,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': RED, 'line-width': width(1) },
  },
  {
    id: 'disruptions-dash',
    type: 'line',
    source: DISRUPTION_SOURCE,
    filter: LINES,
    paint: { 'line-color': '#fff', 'line-width': width(0.35), 'line-dasharray': [3, 3] },
  },
  {
    id: 'disruptions-point',
    type: 'circle',
    source: DISRUPTION_SOURCE,
    filter: POINTS,
    paint: {
      'circle-color': RED,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 11, 8, 14, 10],
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 1.5,
    },
  },
  {
    id: 'disruptions-mark',
    type: 'symbol',
    source: DISRUPTION_SOURCE,
    filter: POINTS,
    minzoom: 8,
    layout: {
      'text-font': font,
      'text-field': '!',
      'text-size': 12,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#fff' },
  },
];

export const DISRUPTION_LAYER_IDS = disruptionLayers([]).map((l) => l.id);
export const DISRUPTION_HIT_LAYER_IDS = ['disruptions-line', 'disruptions-point'];

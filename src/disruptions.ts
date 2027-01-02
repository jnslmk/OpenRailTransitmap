/**
 * Unplanned disruptions on the rail network, read live from the disruption
 * proxy (proxy/server.ts) and drawn over the map. See docs/disruptions.md.
 *
 * Unlike construction closures (src/closures.ts) these are not in the tiles: a
 * signal failure is often over within hours, so the build would be too late.
 */
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import type { Disruption, DisruptionFeed, DisruptionGeometry } from '../shared/disruptions.ts';
import { MODE_SPECS, type Mode } from '../shared/lnvg.ts';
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

export function disruptionFeatures<T extends AffectedLine>(
  disruptions: Disruption[],
  stations: readonly MatchStation[],
  byId: ReadonlyMap<string, T>,
  lineShown: (line: T) => boolean,
): GeoJSON.FeatureCollection<DisruptionGeometry, { id: string; minZoom: number }> {
  return {
    type: 'FeatureCollection',
    features: disruptions.flatMap((d) => {
      const modes = new Set(d.effects.flatMap((effect) => effect.modes));
      return d.geometry.flatMap((geometry) => {
        const lines = matchLines([geometry], stations, byId, (line) =>
          modes.has(line.mode === 'longdistance' ? 'long-distance' : 'regional'),
        );
        const zooms = lines.filter(lineShown).map((line) => MODE_SPECS[line.mode].minzoom);
        if (!zooms.length) return [];
        return [
          {
            type: 'Feature' as const,
            geometry,
            properties: { id: d.id, minZoom: Math.min(...zooms) },
          },
        ];
      });
    }),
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

const HEAVY_RAIL_MODES = new Set<Mode>(['longdistance', 'regional', 'suburban']);
const MODE_ORDER: Record<string, number> = { longdistance: 0, regional: 1, suburban: 2 };

function approxMetres(a: [number, number], b: [number, number]): number {
  const dx = (a[0] - b[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dx, (a[1] - b[1]) * 111_320);
}

export interface AffectedLine {
  id: string;
  ref: string;
  colour: string;
  mode: Mode;
}

type MatchStation = { at: [number, number]; lines: string[] };

/**
 * Match passenger heavy-rail lines whose stations sit on the disrupted section.
 * For routed sections, prefers lines touching at least two stations along the
 * section so crossing lines at a single hub do not dominate.
 */
export function matchAffectedLines(
  disruption: Disruption,
  stations: readonly MatchStation[],
  byId: ReadonlyMap<string, AffectedLine>,
  maxLines = 12,
): AffectedLine[] {
  return matchLines(disruption.geometry, stations, byId, () => true).slice(0, maxLines);
}

function matchLines<T extends AffectedLine>(
  geometry: readonly DisruptionGeometry[],
  stations: readonly MatchStation[],
  byId: ReadonlyMap<string, T>,
  eligible: (line: T) => boolean,
): T[] {
  const vertices: [number, number][] = [];
  let hasLine = false;
  for (const g of geometry) {
    if (g.type === 'Point') vertices.push(g.coordinates);
    else {
      hasLine = true;
      vertices.push(...g.coordinates);
    }
  }
  if (!vertices.length || !stations.length) return [];

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of vertices) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const pad = 0.01;

  const hits = new Map<string, number>();
  for (const st of stations) {
    const [lon, lat] = st.at;
    if (lon < minLon - pad || lon > maxLon + pad || lat < minLat - pad || lat > maxLat + pad) {
      continue;
    }
    if (!vertices.some((v) => approxMetres(st.at, v) <= 500)) continue;
    for (const lineId of st.lines) {
      const line = byId.get(lineId);
      if (!line || !HEAVY_RAIL_MODES.has(line.mode) || !eligible(line)) continue;
      hits.set(lineId, (hits.get(lineId) ?? 0) + 1);
    }
  }
  if (!hits.size) return [];

  const minHits = hasLine && [...hits.values()].some((c) => c >= 2) ? 2 : 1;
  return [...hits.entries()]
    .filter(([, count]) => count >= minHits)
    .map(([id]) => byId.get(id)!)
    .sort((a, b) => {
      const ma = MODE_ORDER[a.mode] ?? 9;
      const mb = MODE_ORDER[b.mode] ?? 9;
      if (ma !== mb) return ma - mb;
      return a.ref.localeCompare(b.ref, 'de', { numeric: true });
    });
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

const AT_CONNECTION_ZOOM: ExpressionSpecification = ['>=', ['zoom'], ['get', 'minZoom']];
const LINES: ExpressionSpecification = [
  'all',
  ['==', ['geometry-type'], 'LineString'],
  AT_CONNECTION_ZOOM,
];
const POINTS: ExpressionSpecification = [
  'all',
  ['==', ['geometry-type'], 'Point'],
  AT_CONNECTION_ZOOM,
];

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

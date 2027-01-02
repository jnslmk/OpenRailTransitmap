/**
 * Canonical bike-commute routing contract shared across the web frontend,
 * the hardened Node bike-routing proxy, and parity tests matching Android's
 * offline `brouter-core` bridge.
 *
 * Raw `.brf` profiles and arbitrary weights never cross this boundary: callers
 * exchange only normalized `BikeRouteOptions` enums and compact `BikeRouteResponse`
 * payloads.
 */

import profileConfig from './brouter/bike-profiles.json' with { type: 'json' };

export const BIKE_PRESETS = ['commute', 'shortest', 'road', 'gravel'] as const;
export type BikePreset = (typeof BIKE_PRESETS)[number];

export const BIKE_SURFACES = ['paved', 'mixed', 'gravel'] as const;
export type BikeSurface = (typeof BIKE_SURFACES)[number];

export const BIKE_ROUTE_PREFS = ['ignore', 'prefer', 'stick'] as const;
export type BikeRoutePref = (typeof BIKE_ROUTE_PREFS)[number];

export const BIKE_AVOID_MODES = ['normal', 'avoid'] as const;
export type BikeAvoidMode = (typeof BIKE_AVOID_MODES)[number];

/** Resolved, fully-populated cycling preferences sent to BRouter adapters. */
export interface BikeRouteOptions {
  preset: BikePreset;
  surface: BikeSurface;
  bikeRoutes: BikeRoutePref;
  avoidSignals: BikeAvoidMode;
  avoidHills: BikeAvoidMode;
}

/** Preset defaults; selecting a preset resets overrides to these values. */
export const BIKE_PRESET_DEFAULTS: Record<BikePreset, Omit<BikeRouteOptions, 'preset'>> = {
  commute: { surface: 'mixed', bikeRoutes: 'prefer', avoidSignals: 'normal', avoidHills: 'normal' },
  shortest: {
    surface: 'mixed',
    bikeRoutes: 'ignore',
    avoidSignals: 'normal',
    avoidHills: 'normal',
  },
  road: { surface: 'paved', bikeRoutes: 'ignore', avoidSignals: 'normal', avoidHills: 'normal' },
  gravel: { surface: 'gravel', bikeRoutes: 'prefer', avoidSignals: 'normal', avoidHills: 'normal' },
};

export const DEFAULT_BIKE_ROUTE_OPTIONS: BikeRouteOptions = {
  preset: 'commute',
  ...BIKE_PRESET_DEFAULTS.commute,
};

export const BIKE_PROFILE_VERSION: string = profileConfig.profileVersion;

/** Default Germany + border buffer coverage box for the web BRouter proxy. */
export const BIKE_COVERAGE_BOUNDS = {
  minLat: 47.0,
  maxLat: 55.3,
  minLon: 5.5,
  maxLon: 15.3,
} as const;

export const DEFAULT_BIKE_MAX_DISTANCE_KM = 150;
export const MIN_BIKE_ROUTE_DISTANCE_M = 25;

export interface BikeSurfaceBreakdown {
  pavedPct: number;
  compactedPct: number;
  unpavedPct: number;
  unknownPct: number;
}

export interface BikeRouteSummary {
  engine: 'brouter';
  profileVersion: string;
  options: BikeRouteOptions;
  distanceM: number;
  durationS: number;
  ascentM: number;
  descentM: number;
  surface: BikeSurfaceBreakdown;
  bikeRoutePct: number;
  signalCount: number;
  dataTimestamp?: string;
}

export interface BikeRouteResponse {
  summary: BikeRouteSummary;
  /** GeoJSON `[lon, lat]` coordinates rounded to 5 decimals (~1.1 m). */
  geometry: [number, number][];
}

export interface ResolvedBRouterProfile {
  profileName: string;
  profileFile: string;
  profileVersion: string;
  keyValues: Record<string, string>;
}

const PRESET_SET = new Set<string>(BIKE_PRESETS);
const SURFACE_SET = new Set<string>(BIKE_SURFACES);
const ROUTE_PREF_SET = new Set<string>(BIKE_ROUTE_PREFS);
const AVOID_SET = new Set<string>(BIKE_AVOID_MODES);

export function isBikePreset(value: unknown): value is BikePreset {
  return typeof value === 'string' && PRESET_SET.has(value);
}

export function isBikeSurface(value: unknown): value is BikeSurface {
  return typeof value === 'string' && SURFACE_SET.has(value);
}

export function isBikeRoutePref(value: unknown): value is BikeRoutePref {
  return typeof value === 'string' && ROUTE_PREF_SET.has(value);
}

export function isBikeAvoidMode(value: unknown): value is BikeAvoidMode {
  return typeof value === 'string' && AVOID_SET.has(value);
}

/**
 * Normalize partial or untrusted bike options safely. Unknown enum values
 * fall back to the selected preset's default rather than throwing.
 */
export function normalizeBikeRouteOptions(
  partial?: Partial<Record<keyof BikeRouteOptions, unknown>> | null,
): BikeRouteOptions {
  const preset: BikePreset = isBikePreset(partial?.preset) ? partial.preset : 'commute';
  const defaults = BIKE_PRESET_DEFAULTS[preset];
  return {
    preset,
    surface: isBikeSurface(partial?.surface) ? partial.surface : defaults.surface,
    bikeRoutes: isBikeRoutePref(partial?.bikeRoutes) ? partial.bikeRoutes : defaults.bikeRoutes,
    avoidSignals: isBikeAvoidMode(partial?.avoidSignals)
      ? partial.avoidSignals
      : defaults.avoidSignals,
    avoidHills: isBikeAvoidMode(partial?.avoidHills) ? partial.avoidHills : defaults.avoidHills,
  };
}

export function bikeRouteOptionsForPreset(preset: BikePreset): BikeRouteOptions {
  return { preset, ...BIKE_PRESET_DEFAULTS[preset] };
}

export function bikeRouteOptionsEqual(a: BikeRouteOptions, b: BikeRouteOptions): boolean {
  return (
    a.preset === b.preset &&
    a.surface === b.surface &&
    a.bikeRoutes === b.bikeRoutes &&
    a.avoidSignals === b.avoidSignals &&
    a.avoidHills === b.avoidHills
  );
}

export function hasBikeRouteOverrides(options: BikeRouteOptions): boolean {
  const defaults = BIKE_PRESET_DEFAULTS[options.preset];
  return (
    options.surface !== defaults.surface ||
    options.bikeRoutes !== defaults.bikeRoutes ||
    options.avoidSignals !== defaults.avoidSignals ||
    options.avoidHills !== defaults.avoidHills
  );
}

export function isDefaultBikeRouteOptions(options: BikeRouteOptions): boolean {
  return bikeRouteOptionsEqual(options, DEFAULT_BIKE_ROUTE_OPTIONS);
}

/** Stable compact key for cache entries and `journeyIdentity()`. */
export function bikeRouteFingerprint(options: BikeRouteOptions): string {
  return `${options.preset}:${options.surface}:${options.bikeRoutes}:${options.avoidSignals}:${options.avoidHills}`;
}

/** Read URL query parameters (`bpreset`, `bsurface`, `broutes`, `bsignals`, `bhills`). */
export function readBikeRouteUrlParams(q: URLSearchParams): BikeRouteOptions {
  return normalizeBikeRouteOptions({
    preset: q.get('bpreset') ?? undefined,
    surface: q.get('bsurface') ?? undefined,
    bikeRoutes: q.get('broutes') ?? undefined,
    avoidSignals: q.get('bsignals') ?? undefined,
    avoidHills: q.get('bhills') ?? undefined,
  });
}

/** Write non-default bike-routing URL query parameters, omitting defaults. */
export function writeBikeRouteUrlParams(q: URLSearchParams, options: BikeRouteOptions): void {
  const normalized = normalizeBikeRouteOptions(options);
  const defaults = BIKE_PRESET_DEFAULTS[normalized.preset];
  if (normalized.preset !== 'commute') q.set('bpreset', normalized.preset);
  if (normalized.surface !== defaults.surface) q.set('bsurface', normalized.surface);
  if (normalized.bikeRoutes !== defaults.bikeRoutes) q.set('broutes', normalized.bikeRoutes);
  if (normalized.avoidSignals !== 'normal') q.set('bsignals', normalized.avoidSignals);
  if (normalized.avoidHills !== 'normal') q.set('bhills', normalized.avoidHills);
}

/** Build query parameters for `GET /bike-route`. */
export function bikeRouteApiParams(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  options: BikeRouteOptions,
): Record<string, string> {
  const normalized = normalizeBikeRouteOptions(options);
  return {
    from: `${from.lat.toFixed(5)},${from.lon.toFixed(5)}`,
    to: `${to.lat.toFixed(5)},${to.lon.toFixed(5)}`,
    preset: normalized.preset,
    surface: normalized.surface,
    routes: normalized.bikeRoutes,
    signals: normalized.avoidSignals,
    hills: normalized.avoidHills,
  };
}

/**
 * Strict server-side parser for `GET /bike-route` query params.
 * Rejects explicitly supplied unknown enum values (returns `null` -> HTTP 400),
 * while omitted params default safely from the chosen preset.
 */
export function parseBikeRouteApiOptions(q: URLSearchParams): BikeRouteOptions | null {
  const rawPreset = q.get('preset');
  if (rawPreset !== null && !isBikePreset(rawPreset)) return null;
  const preset: BikePreset = rawPreset ?? 'commute';
  const defaults = BIKE_PRESET_DEFAULTS[preset];

  const rawSurface = q.get('surface');
  if (rawSurface !== null && !isBikeSurface(rawSurface)) return null;
  const rawRoutes = q.get('routes');
  if (rawRoutes !== null && !isBikeRoutePref(rawRoutes)) return null;
  const rawSignals = q.get('signals');
  if (rawSignals !== null && !isBikeAvoidMode(rawSignals)) return null;
  const rawHills = q.get('hills');
  if (rawHills !== null && !isBikeAvoidMode(rawHills)) return null;

  return {
    preset,
    surface: rawSurface ?? defaults.surface,
    bikeRoutes: rawRoutes ?? defaults.bikeRoutes,
    avoidSignals: rawSignals ?? defaults.avoidSignals,
    avoidHills: rawHills ?? defaults.avoidHills,
  };
}

/** Map canonical `BikeRouteOptions` onto curated MIT `.brf` template + `keyValues`. */
export function resolveBRouterProfile(options: BikeRouteOptions): ResolvedBRouterProfile {
  const normalized = normalizeBikeRouteOptions(options);
  const presetSpec = profileConfig.presets[normalized.preset];
  const kv = profileConfig.keyValueMappings;
  return {
    profileName: presetSpec.profileName,
    profileFile: presetSpec.profileFile,
    profileVersion: profileConfig.profileVersion,
    keyValues: {
      [kv.surface.key]: kv.surface.values[normalized.surface],
      [kv.bikeRoutes.key]: kv.bikeRoutes.values[normalized.bikeRoutes],
      [kv.avoidSignals.key]: kv.avoidSignals.values[normalized.avoidSignals],
      [kv.avoidHills.key]: kv.avoidHills.values[normalized.avoidHills],
    },
  };
}

// ---------------------------------------------------------------------------
// Geography helpers
// ---------------------------------------------------------------------------

export interface LatLon {
  lat: number;
  lon: number;
}

export function parseLatLon(raw: string | null): LatLon | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  const latStr = parts[0].trim();
  const lonStr = parts[1].trim();
  if (!latStr || !lonStr) return null;
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

export function haversineDistanceM(a: LatLon, b: LatLon): number {
  const R = 6_371_000;
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isWithinCoverageBounds(
  point: LatLon,
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number } = BIKE_COVERAGE_BOUNDS,
): boolean {
  return (
    point.lat >= bounds.minLat &&
    point.lat <= bounds.maxLat &&
    point.lon >= bounds.minLon &&
    point.lon <= bounds.maxLon
  );
}

// ---------------------------------------------------------------------------
// BRouter GeoJSON + messages summarization
// ---------------------------------------------------------------------------

const PAVED_SURFACES = new Set<string>(profileConfig.tagClassification.surfaces.paved);
const COMPACTED_SURFACES = new Set<string>(profileConfig.tagClassification.surfaces.compacted);
const UNPAVED_SURFACES = new Set<string>(profileConfig.tagClassification.surfaces.unpaved);
const TRACKTYPE_FALLBACK: Readonly<Record<string, keyof BikeSurfaceBreakdown>> = {
  grade1: 'pavedPct',
  grade2: 'compactedPct',
  grade3: 'unpavedPct',
  grade4: 'unpavedPct',
  grade5: 'unpavedPct',
};
const BIKE_ROUTE_TAGS = new Set<string>(profileConfig.tagClassification.bikeRouteTags);
const CYCLEWAY_KEYS = new Set<string>(profileConfig.tagClassification.cyclewayKeys);
const CYCLEWAY_EXCLUDED = new Set<string>(profileConfig.tagClassification.cyclewayExcludedValues);
const SIGNAL_NODE_TAGS = new Set<string>(profileConfig.tagClassification.signalNodeTags);

type SurfaceBucket = 'paved' | 'compacted' | 'unpaved' | 'unknown';

export function classifyWayTags(wayTags: string): { surface: SurfaceBucket; bikeRoute: boolean } {
  let surfaceTag: string | null = null;
  let tracktypeTag: string | null = null;
  let bikeRoute = false;

  for (const token of wayTags.trim().split(/\s+/)) {
    if (!token) continue;
    if (BIKE_ROUTE_TAGS.has(token)) bikeRoute = true;
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    const key = token.slice(0, eq);
    const value = token.slice(eq + 1);
    if (key === 'surface' && !surfaceTag) surfaceTag = value;
    else if (key === 'tracktype' && !tracktypeTag) tracktypeTag = value;
    else if (CYCLEWAY_KEYS.has(key) && value && !CYCLEWAY_EXCLUDED.has(value)) {
      bikeRoute = true;
    }
  }

  let surface: SurfaceBucket = 'unknown';
  if (surfaceTag) {
    if (PAVED_SURFACES.has(surfaceTag)) surface = 'paved';
    else if (COMPACTED_SURFACES.has(surfaceTag)) surface = 'compacted';
    else if (UNPAVED_SURFACES.has(surfaceTag)) surface = 'unpaved';
  } else if (tracktypeTag && tracktypeTag in TRACKTYPE_FALLBACK) {
    const mapped = TRACKTYPE_FALLBACK[tracktypeTag];
    surface = mapped === 'pavedPct' ? 'paved' : mapped === 'compactedPct' ? 'compacted' : 'unpaved';
  }

  return { surface, bikeRoute };
}

export function isSignalNodeTags(nodeTags: string): boolean {
  if (!nodeTags.trim()) return false;
  for (const token of nodeTags.trim().split(/\s+/)) {
    if (SIGNAL_NODE_TAGS.has(token)) return true;
  }
  return false;
}

/** Round non-negative weights to integer percentages summing to 100 (or all 0 if total is 0). */
function toRoundedPercentages(
  values: readonly [number, number, number, number],
): [number, number, number, number] {
  const total = values[0] + values[1] + values[2] + values[3];
  if (total <= 0) return [0, 0, 0, 0];
  const exact = values.map((v) => (v / total) * 100);
  const floors = exact.map((v) => Math.floor(v)) as [number, number, number, number];
  const remainder = 100 - (floors[0] + floors[1] + floors[2] + floors[3]);
  const order = exact
    .map((v, i) => ({ i, frac: v - floors[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; k < remainder; k++) {
    floors[order[k].i]++;
  }
  return floors;
}

/**
 * Symmetric hysteresis elevation descent filter (10 m deadband) so small DEM
 * jitter does not inflate reported descent meters.
 */
export function computeFilteredDescentM(elevations: readonly number[], thresholdM = 10): number {
  let high: number | null = null;
  let low: number | null = null;
  let descending = false;
  let descent = 0;

  for (const elev of elevations) {
    if (!Number.isFinite(elev)) continue;
    if (high === null || low === null) {
      high = elev;
      low = elev;
      continue;
    }
    if (!descending) {
      if (elev > high) {
        high = elev;
      } else if (high - elev >= thresholdM) {
        descending = true;
        low = elev;
      }
    } else {
      if (elev < low) {
        low = elev;
      } else if (elev - low >= thresholdM) {
        descent += high - low;
        descending = false;
        high = elev;
        low = elev;
      }
    }
  }
  if (descending && high !== null && low !== null) {
    descent += high - low;
  }
  return Math.round(descent);
}

interface RawBRouterFeature {
  properties?: Record<string, unknown>;
  geometry?: {
    type?: string;
    coordinates?: unknown[];
  };
}

interface RawBRouterFeatureCollection {
  features?: RawBRouterFeature[];
}

function parseNumericProperty(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Parse a BRouter GeoJSON response (`format=geojson`) into the compact shared
 * `BikeRouteResponse` payload.
 */
export function parseBRouterGeoJson(
  raw: unknown,
  options: BikeRouteOptions,
  dataTimestamp?: string,
): BikeRouteResponse {
  const fc = raw as RawBRouterFeatureCollection | null;
  const feature = fc?.features?.[0];
  if (
    !feature ||
    feature.geometry?.type !== 'LineString' ||
    !Array.isArray(feature.geometry.coordinates)
  ) {
    throw new Error('BRouter response missing LineString geometry');
  }

  const geometry: [number, number][] = [];
  const elevations: number[] = [];
  for (const coord of feature.geometry.coordinates) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lon = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    geometry.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
    if (coord.length >= 3) {
      const ele = Number(coord[2]);
      if (Number.isFinite(ele)) elevations.push(ele);
    }
  }
  if (geometry.length < 2) {
    throw new Error('BRouter response has fewer than two route coordinates');
  }

  const props = feature.properties ?? {};
  const distanceM = Math.max(0, Math.round(parseNumericProperty(props['track-length']) ?? 0));
  const durationS = Math.max(0, Math.round(parseNumericProperty(props['total-time']) ?? 0));
  const ascentM = Math.max(0, Math.round(parseNumericProperty(props['filtered ascend']) ?? 0));
  const plainAscend = parseNumericProperty(props['plain-ascend']);
  const descentM =
    elevations.length >= 2
      ? computeFilteredDescentM(elevations)
      : plainAscend !== null
        ? Math.max(0, Math.round(ascentM - plainAscend))
        : 0;

  let pavedM = 0;
  let compactedM = 0;
  let unpavedM = 0;
  let unknownM = 0;
  let bikeRouteM = 0;
  let messageDistM = 0;
  let signalCount = 0;

  const messages = props.messages;
  if (Array.isArray(messages) && messages.length > 1 && Array.isArray(messages[0])) {
    const header = (messages[0] as unknown[]).map((h) => String(h));
    const distIdx = header.indexOf('Distance');
    const wayIdx = header.indexOf('WayTags');
    const nodeIdx = header.indexOf('NodeTags');

    for (let i = 1; i < messages.length; i++) {
      const row: unknown = messages[i];
      if (!Array.isArray(row)) continue;
      const segDist = distIdx >= 0 ? Math.max(0, Number(row[distIdx]) || 0) : 0;
      const wayTags = wayIdx >= 0 ? String(row[wayIdx] ?? '') : '';
      const nodeTags = nodeIdx >= 0 ? String(row[nodeIdx] ?? '') : '';

      if (segDist > 0) {
        messageDistM += segDist;
        const classified = classifyWayTags(wayTags);
        if (classified.surface === 'paved') pavedM += segDist;
        else if (classified.surface === 'compacted') compactedM += segDist;
        else if (classified.surface === 'unpaved') unpavedM += segDist;
        else unknownM += segDist;
        if (classified.bikeRoute) bikeRouteM += segDist;
      }
      if (isSignalNodeTags(nodeTags)) {
        signalCount++;
      }
    }
  }

  const [pavedPct, compactedPct, unpavedPct, unknownPct] = toRoundedPercentages([
    pavedM,
    compactedM,
    unpavedM,
    unknownM,
  ]);
  const bikeRoutePct = messageDistM > 0 ? Math.round((bikeRouteM / messageDistM) * 100) : 0;

  return {
    summary: {
      engine: 'brouter',
      profileVersion: BIKE_PROFILE_VERSION,
      options: normalizeBikeRouteOptions(options),
      distanceM: distanceM || Math.round(messageDistM),
      durationS,
      ascentM,
      descentM,
      surface: { pavedPct, compactedPct, unpavedPct, unknownPct },
      bikeRoutePct,
      signalCount,
      ...(dataTimestamp ? { dataTimestamp } : {}),
    },
    geometry,
  };
}

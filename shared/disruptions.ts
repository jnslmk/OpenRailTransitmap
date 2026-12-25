/**
 * What the disruption proxy (proxy/) serves and the app draws: the unplanned
 * disruptions on the German rail network right now, already placed on the
 * track. See docs/disruptions.md.
 */

/** What a disruption does to traffic, from the feed's `wirkung`. */
export type DisruptionEffect =
  | 'cancelled'
  | 'partly-cancelled'
  | 'diverted'
  | 'delayed'
  | 'held'
  | 'single-track'
  | 'changed'
  | 'other';

export type DisruptionMode = 'long-distance' | 'regional' | 'freight';

export type DisruptionGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'LineString'; coordinates: [number, number][] };

export interface BypassStation {
  ril100: string;
  name: string;
  eva?: string;
  at: [number, number];
}

export interface DisruptionBypass {
  /** Disrupted section endpoint names. */
  from: string;
  to: string;
  /** Direct disrupted track length in km. */
  directKm: number;
  /** Bypass rail track length in km. */
  detourKm: number;
  /** Suggested intermediate `via` stations along the rail bypass. */
  via: BypassStation[];
}

export interface Disruption {
  id: string;
  /** DB's category and sub-category, in German. */
  cause: string;
  subcause: string;
  /** DB's free text, in German, often operational shorthand. */
  text: string;
  /** Only entries that touch passenger trains. */
  effects: { effect: DisruptionEffect; modes: DisruptionMode[] }[];
  severe: boolean;
  /** Berlin wall-clock time without an offset, as the feed states it. */
  begin: string;
  end: string;
  section: string;
  /** VzG line numbers. */
  lines: number[];
  /** Empty where nothing in the record could be placed on the map. */
  geometry: DisruptionGeometry[];
  /** Computed rail bypasses around disrupted sections, when a rail detour exists. */
  bypasses?: DisruptionBypass[];
}

export interface DisruptionFeed {
  /** When DB was last read successfully, ISO 8601 with offset. */
  fetchedAt: string;
  disruptions: Disruption[];
}

export interface DisruptionBypassesResponse {
  fetchedAt: string;
  bypasses: Record<string, DisruptionBypass[]>;
}

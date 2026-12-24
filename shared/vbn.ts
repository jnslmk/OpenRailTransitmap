/**
 * What the proxy serves from VBN's GTFS-Realtime trip updates. The data is
 * CC BY-SA 4.0 and has to be credited where it is shown.
 */

/** One `stop_time_update`. Delays are seconds against the timetable. */
export interface VbnStopUpdate {
  sequence: number;
  /** VBN's realtime stop number, which is not the timetable's stop id. */
  stopId: string;
  arrivalDelay?: number;
  departureDelay?: number;
  noData?: boolean;
}

export interface VbnTripUpdate {
  startDate: string;
  startTime: string;
  cancelled: boolean;
  /** Only the stops where something changes; a delay holds until the next one. */
  stops: VbnStopUpdate[];
}

export interface VbnTripUpdates {
  /** When VBN made the snapshot. */
  timestamp: string;
  /** By VBN trip id. One id can be listed for more than one service date. */
  trips: Record<string, VbnTripUpdate[]>;
}

/** The most trips one request may ask for. */
export const VBN_MAX_TRIPS = 100;

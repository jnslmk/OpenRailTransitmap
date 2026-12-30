/**
 * Station metadata and live elevator/escalator status served by rail-api.lemke.dev.
 */

export type SteplessAccess = 'yes' | 'partial' | 'no' | 'unknown';

export interface FacilityOutage {
  /** DB equipment number, or OpenStation equipment ID when no number is supplied. */
  id: number | string;
  type: 'elevator' | 'escalator';
  /** Location description from DB, in German (e.g. "zu Gleis 1/2"). */
  description: string;
  state: 'inactive' | 'unknown';
  /** Optional provider explanation and its language. */
  explanation?: string;
  explanationLang?: string;
}

export interface StationLiveFacilities {
  /** SIRI response timestamp, ISO 8601. */
  fetchedAt: string;
  elevatorsTotal: number;
  escalatorsTotal: number;
  outages: FacilityOutage[];
}

export interface StationFacilities {
  /** 7-digit EVA / UIC station number. */
  eva: string;
  /** DB StaDa internal station number. */
  stationNumber: number;
  name: string;
  category?: number;
  steplessAccess: SteplessAccess;
  bicycleParking?: boolean;
  lockers?: boolean;
  wifi?: boolean;
  /** Live lift/escalator counts and outages, or null when current SIRI data is unavailable. */
  facilities: StationLiveFacilities | null;
  /** NeTEx publication timestamp, ISO 8601. */
  fetchedAt: string;
}

export interface StationFacilitiesBatch {
  stations: Record<string, StationFacilities>;
}

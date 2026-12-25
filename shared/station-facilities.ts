/**
 * Station metadata (DB StaDa) and live elevator/escalator status (DB FaSta)
 * served by rail-api.lemke.dev.
 */

export type SteplessAccess = 'yes' | 'partial' | 'no' | 'unknown';

export interface FacilityOutage {
  /** DB FaSta equipment number. */
  id: number;
  type: 'elevator' | 'escalator';
  /** Location description from DB, in German (e.g. "zu Gleis 1/2"). */
  description: string;
  state: 'inactive' | 'unknown';
  /** Optional German explanation when DB supplies one. */
  explanation?: string;
}

export interface StationLiveFacilities {
  /** When FaSta was last read successfully, ISO 8601. */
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
  bicycleParking: boolean;
  lockers: boolean;
  wifi: boolean;
  /** Live lift/escalator counts and outages, or null when FaSta is unavailable. */
  facilities: StationLiveFacilities | null;
  /** When StaDa was last refreshed, ISO 8601. */
  fetchedAt: string;
}

export interface StationFacilitiesBatch {
  stations: Record<string, StationFacilities>;
}

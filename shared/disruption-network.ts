/**
 * The file the nightly build publishes for the disruption proxy: heavy-rail
 * track and the positions of DB's operating points.
 *
 * It exists so the proxy can put a disruption on the track with the router the
 * construction closures use, without reading a 4 GB OSM extract itself.
 * Coordinates are integers of 1e-6 degrees - the precision the router joins
 * ways at - and each way stores its first pair followed by deltas.
 */
import type { Coord, RailWay } from '../pipeline/lib/railpath.ts';

export const NETWORK_FILE = 'disruption-network.json.gz';

/** `[ref, service, coords]` */
type PackedWay = [string, 0 | 1, number[]];

export interface PackedNetwork {
  version: 1;
  points: Record<string, Coord>;
  /** Optional OSM station/operating-point names keyed by RIL100. */
  names?: Record<string, string>;
  ways: PackedWay[];
}

/** DB pads RIL 100 codes to a fixed width, and OSM mostly does not. */
export const operatingPointKey = (code: string) => code.trim().replace(/\s+/g, ' ');

export function packWay(way: RailWay): PackedWay {
  const out: number[] = [];
  let px = 0;
  let py = 0;
  for (const [lon, lat] of way.coords) {
    const x = Math.round(lon * 1e6);
    const y = Math.round(lat * 1e6);
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return [way.ref ?? '', way.service ? 1 : 0, out];
}

export function unpackWay([ref, service, deltas]: PackedWay, index: number): RailWay {
  const coords: Coord[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < deltas.length; i += 2) {
    x += deltas[i];
    y += deltas[i + 1];
    coords.push([x / 1e6, y / 1e6]);
  }
  return {
    id: String(index),
    coords,
    ref: ref || undefined,
    service: service ? 'yes' : undefined,
  };
}

/** A strecken.info `stoerungen` record into what the map draws. */
import { toWgs84 } from '../pipeline/lib/mercator.ts';
import { routeBetween, type Coord, type RailGraph } from '../pipeline/lib/railpath.ts';
import type {
  Disruption,
  DisruptionBypass,
  DisruptionEffect,
  DisruptionGeometry,
  DisruptionMode,
} from '../shared/disruptions.ts';
import { operatingPointKey } from '../shared/disruption-network.ts';
import { computeBypass } from './bypass.ts';
import type { StadaIndex } from './db-api.ts';

interface RawPlace {
  ril100: string;
  langname?: string | null;
}

export interface RawDisruption {
  key: string;
  cause?: string | null;
  subcause?: string | null;
  text?: string | null;
  wirkungenMitVerkehrsarten: { wirkung: string; verkehrsarten: string[] }[];
  gleisEinschraenkung?: string | null;
  zeitraum: { beginn: string; ende: string };
  betriebsstellen: RawPlace[];
  abschnitte: { von: RawPlace; bis: RawPlace; streckennummer?: number | null }[];
  koordinaten: { x: number; y: number }[];
  geschlossen: boolean;
  abgelaufen: boolean;
}

export interface Network {
  graph: RailGraph;
  points: Record<string, Coord>;
  names?: Record<string, string>;
}

const EFFECTS: Record<string, DisruptionEffect> = {
  AUSFALL: 'cancelled',
  TOTALSPERRUNG: 'cancelled',
  TEILAUSFALL: 'partly-cancelled',
  UMLEITUNG: 'diverted',
  UMLEITUNG_UNTER_ERLEICHTERTEN_BEDINGUNGEN: 'diverted',
  FAHRZEITVERLAENGERUNG: 'delayed',
  ZURUECKHALTEN_VON_ZUEGEN: 'held',
  GGL_MIT_ZS_6: 'single-track',
  GGL_MIT_ZS_8: 'single-track',
  ABWEICHUNG_VOM_FPL: 'changed',
};

const MODES: Record<string, DisruptionMode> = {
  SPFV: 'long-distance',
  SPNV: 'regional',
  SGV: 'freight',
};

const round = ([lon, lat]: Coord): Coord => [Number(lon.toFixed(5)), Number(lat.toFixed(5))];
const placeName = (p: RawPlace) => p.langname?.trim() || operatingPointKey(p.ril100);
const unique = <T>(values: T[]) => [...new Set(values)];

const BYPASS_EFFECTS = new Set<DisruptionEffect>(['cancelled', 'partly-cancelled', 'diverted']);

/** Sections routed along the track, a point for every other named place, and rail bypasses. */
function locate(
  raw: RawDisruption,
  network: Network | null,
  wantBypasses: boolean,
  stada: StadaIndex | null,
): { geometry: DisruptionGeometry[]; bypasses: DisruptionBypass[] } {
  const out: DisruptionGeometry[] = [];
  const bypasses: DisruptionBypass[] = [];
  const covered = new Set<string>();
  const seen = new Set<string>();
  const points = new Set<string>();
  const at = (p: RawPlace) => {
    const k = operatingPointKey(p.ril100);
    return network?.points[k] ?? stada?.ril100Coords[k];
  };
  const point = (c: Coord) => {
    const coordinates = round(c);
    if (points.has(String(coordinates))) return;
    points.add(String(coordinates));
    out.push({ type: 'Point', coordinates });
  };

  for (const { von, bis, streckennummer } of raw.abschnitte) {
    const ends = [von, bis].map((p) => operatingPointKey(p.ril100));
    // The feed lists a section once for each direction.
    const key = `${[...ends].sort().join('|')}|${streckennummer ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ends.forEach((e) => covered.add(e));
    const from = at(von);
    const to = at(bis);
    const path =
      network && from && to && ends[0] !== ends[1]
        ? routeBetween(network.graph, from, to, {
            routes: streckennummer ? [streckennummer] : [],
          })
        : null;
    if (path) {
      out.push({ type: 'LineString', coordinates: path.coords.map(round) });
      if (wantBypasses && network && from && to && bypasses.length < 2) {
        const bypass = computeBypass(
          network.graph,
          from,
          to,
          path,
          placeName(von),
          placeName(bis),
          { points: network.points, names: network.names },
        );
        if (bypass) bypasses.push(bypass);
      }
    }
    // Never a chord: an end that cannot be routed is marked where it is.
    else [from, to].forEach((c) => c && point(c));
  }

  for (const place of raw.betriebsstellen) {
    const c = at(place);
    if (c && !covered.has(operatingPointKey(place.ril100))) point(c);
  }

  if (!out.length) raw.koordinaten.forEach(({ x, y }) => point(toWgs84(x, y)));
  return { geometry: out, bypasses };
}

/** "A - B" for the sections, else the places named. */
function sectionName(raw: RawDisruption): string {
  const sections = unique(
    raw.abschnitte.map(({ von, bis }) => {
      const ends = unique([placeName(von), placeName(bis)]).sort((a, b) =>
        a.localeCompare(b, 'de'),
      );
      return ends.join(' \u2013 ');
    }),
  );
  const names = sections.length ? sections : unique(raw.betriebsstellen.map(placeName));
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
}

/** Null for what a passenger map does not show: over, or freight only. */
export function normalise(
  raw: RawDisruption,
  network: Network | null,
  stada: StadaIndex | null = null,
): Disruption | null {
  if (raw.geschlossen || raw.abgelaufen) return null;
  const effects = raw.wirkungenMitVerkehrsarten.flatMap((w) => {
    const modes = w.verkehrsarten.flatMap((v) => MODES[v] ?? []);
    return modes.some((m) => m !== 'freight')
      ? [{ effect: EFFECTS[w.wirkung] ?? 'other', modes }]
      : [];
  });
  if (!effects.length) return null;
  const severe = raw.gleisEinschraenkung === 'SCHWER';
  const wantBypasses = severe || effects.some((e) => BYPASS_EFFECTS.has(e.effect));
  const { geometry, bypasses } = locate(raw, network, wantBypasses, stada);
  return {
    id: raw.key,
    cause: raw.cause?.trim() ?? '',
    subcause: raw.subcause?.trim() ?? '',
    text: raw.text?.trim() ?? '',
    effects,
    severe,
    begin: raw.zeitraum.beginn,
    end: raw.zeitraum.ende,
    section: sectionName(raw),
    lines: unique(raw.abschnitte.flatMap((a) => a.streckennummer ?? [])),
    geometry,
    ...(bypasses.length ? { bypasses } : {}),
  };
}

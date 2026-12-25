/**
 * Design tokens extracted from the reference document:
 * "Streckenfahrplan LNVG Niedersachsen 2025" (1190.552 x 1133.858 pt).
 *
 * Colours were read directly from the PDF's `scn` colour operators and line
 * weights from its `w` operators, so these are the source document's actual
 * values rather than an approximation.
 */

/** The 13 colours used by the reference map. */
export const LNVG = {
  // Line colours
  darkBlue: '#014895',
  blue: '#0069b4',
  lightBlue: '#87b6dd',
  red: '#e30513', // DB red - long-distance spines
  teal: '#00887d',
  green: '#4b8f46',
  purple: '#951b81',
  yellow: '#fed060',
  paleYellow: '#ffe496',

  // Ground / basemap
  paleBlue: '#c8dcf3', // water
  ground: '#f2f2f2', // land
  grey: '#dadad9', // borders, disused
  white: '#ffffff',
} as const;

/**
 * Deterministic fallback palette for lines with no OSM `colour` tag.
 * Ordered so that adjacent hashes land on visually distinct hues.
 */
export const FALLBACK_PALETTE: readonly string[] = [
  LNVG.darkBlue,
  LNVG.teal,
  LNVG.purple,
  LNVG.green,
  LNVG.blue,
  LNVG.red,
  LNVG.yellow,
  LNVG.lightBlue,
];

/**
 * FlixBus green, the one colour the coach feed publishes - every route in it
 * carries `73D700`. Deliberately *not* in the `LNVG` block above, which is the
 * reference document's own palette read out of its colour operators; this is an
 * operator's brand colour arriving with the data, the same way an OSM `colour`
 * tag does, and it is kept verbatim for the same reason.
 */
export const COACH_GREEN = '#73d700';

/**
 * Quiet slate for regular local buses (`bus` tier), keeping them subordinate
 * to rail lines and frequent trunk buses (`bustrunk`, painted in `LNVG.teal`).
 */
export const BUS_SLATE = '#5f7080';

/**
 * Mode categories. These are the user-selectable layers, and they drive the
 * three-step line-weight hierarchy of the reference map (2.24 / 2.80 / 3.36 pt).
 *
 * `bustrunk`, `bus` and `coach` are the modes the reference document has no
 * equivalent for, because a Streckenfahrplan is a rail document. They sit below
 * rail in draw order and weight, and are dashed to stay visually distinct from
 * fixed-track infrastructure.
 */
export type Mode =
  'longdistance' | 'regional' | 'suburban' | 'subway' | 'tram' | 'bustrunk' | 'bus' | 'coach';

export const MODES: readonly Mode[] = [
  'longdistance',
  'regional',
  'suburban',
  'subway',
  'tram',
  'bustrunk',
  'bus',
  'coach',
];

/** True for local/regional bus tiers served from the separate `bus.pmtiles` archive. */
export const isBusMode = (mode: Mode): boolean => mode === 'bustrunk' || mode === 'bus';

export interface ModeSpec {
  /** Reference line weight in points. */
  weightPt: number;
  /** Lowest zoom at which this mode is drawn (keeps the urban layers affordable). */
  minzoom: number;
  /** Colour used when a line carries no OSM `colour` tag and no override. */
  defaultColour: string;
  /** Draw order - higher sits on top. */
  order: number;
  /**
   * Dash pattern in line-width units, for a mode that does not run on rails.
   * Solid when absent, which is every mode the reference document draws.
   */
  dash?: readonly [number, number];
}

export const MODE_SPECS: Record<Mode, ModeSpec> = {
  longdistance: { weightPt: 3.364, minzoom: 0, defaultColour: LNVG.red, order: 50 },
  regional: { weightPt: 2.804, minzoom: 6, defaultColour: LNVG.darkBlue, order: 40 },
  suburban: { weightPt: 2.804, minzoom: 7, defaultColour: LNVG.green, order: 30 },
  subway: { weightPt: 2.243, minzoom: 9, defaultColour: LNVG.blue, order: 20 },
  tram: { weightPt: 2.243, minzoom: 10, defaultColour: LNVG.purple, order: 10 },
  bustrunk: {
    weightPt: 2.0,
    minzoom: 10,
    defaultColour: LNVG.teal,
    order: 8,
    dash: [2.4, 1.4],
  },
  // Dashed because it is not a railway, and a coach drawn like a line of route
  // would claim infrastructure that is not there - the same honesty the
  // closure overlay applies when it refuses to chord between operating points.
  coach: {
    weightPt: 2.243,
    minzoom: 5,
    defaultColour: COACH_GREEN,
    order: 5,
    dash: [2.4, 1.6],
  },
  bus: {
    weightPt: 1.5,
    minzoom: 12,
    defaultColour: BUS_SLATE,
    order: 3,
    dash: [1.8, 1.4],
  },
};

/** Points -> screen pixels. The reference is a print document; 1pt renders ~1.4px well. */
export const PT_TO_PX = 1.4;

/**
 * Stable hash so a line keeps the same fallback colour across nightly rebuilds.
 * Keyed on network + ref rather than on OSM relation id, which is not stable.
 */
export function fallbackColour(key: string, mode: Mode): string {
  // Long-distance reads as a single family of red spines on the reference map,
  // so it keeps the mode colour rather than getting a per-line hue. Coach is the
  // same case arrived at from the other direction: the feed gives every route
  // one brand colour, so the family *is* the colour and a per-line hue would be
  // this map inventing a distinction the operator does not make.
  if (mode === 'longdistance' || mode === 'coach' || isBusMode(mode) || !key) {
    return MODE_SPECS[mode].defaultColour;
  }
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return FALLBACK_PALETTE[Math.abs(h) % FALLBACK_PALETTE.length];
}

/**
 * Readable label colour for a badge painted `colour` (a `#rrggbb` value):
 * white on a dark line, black on a light one. The threshold is the
 * luminance at which contrast against white and against black is equal, so
 * every badge picks whichever of the two it actually reads better on -
 * needed because line colours span the full range from `#006531` to a pale
 * yellow, and a single hard-coded label colour is unreadable on one end.
 *
 * Deliberately computed rather than taken from a feed's `route_text_color`,
 * which is routinely absent or left at white over a light background.
 */
export function textOn(colour: string): string {
  const channel = (i: number) => {
    const c = parseInt(colour.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > Math.sqrt(0.05 * 1.05) - 0.05 ? '#000000' : '#ffffff';
}

/**
 * True when `#rrggbb` is near-white / near-ground (`#f2f2f2`) and would be
 * invisible as a route band on the light basemap. Keeps saturated yellows
 * (`#fed060`, `#ffe496`, `#ffff00`) while rejecting whites, off-whites, and
 * very pale greys where all three RGB channels are >= 217 (85%).
 */
function isNearWhite(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return Math.min(r, g, b) >= 217;
}

/** Normalise an OSM `colour` value to `#rrggbb`, or null if unusable/invisible. */
export function normaliseColour(raw: string | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  let hex: string | null;
  if (/^#[0-9a-f]{6}$/.test(v)) hex = v;
  else if (/^#[0-9a-f]{3}$/.test(v))
    hex =
      '#' +
      v
        .slice(1)
        .split('')
        .map((c) => c + c)
        .join('');
  else {
    const named: Record<string, string> = {
      red: '#e30513',
      blue: '#0069b4',
      green: '#4b8f46',
      yellow: '#fed060',
      purple: '#951b81',
      violet: '#951b81',
      orange: '#e8720c',
      brown: '#8b5a2b',
      black: '#1a1a1a',
      grey: '#808080',
      gray: '#808080',
      magenta: '#e6007e',
      cyan: '#00a5b5',
      pink: '#e6007e',
    };
    hex = named[v] ?? null;
  }
  if (!hex || isNearWhite(hex)) return null;
  return hex;
}

/**
 * One band's pitch in screen pixels at the reference scale (offset factor 1).
 *
 * Every bundled band is spaced at 1.24x the nominal regional weight so that
 * even adjacent long-distance bands retain a clear, visible hairline gap from
 * z8 upward over both raster and vector basemaps. Both the route bands and the
 * station marks that span them measure in this unit, so it lives here rather
 * than in either of them.
 */
export const BUNDLE_PITCH_PX = MODE_SPECS.regional.weightPt * PT_TO_PX * 1.24;

/**
 * How line weights grow with zoom, and how far a bundle fans out at each -
 * two curves the style paints from and the tile build has to know about, so
 * they live beside the pitch they are measured in rather than in either.
 *
 * From z8 upward, the spread curve stays ahead of the weight curve so adjacent
 * bands never slam into one another into an undifferentiated colour wall.
 */
export const LINE_WEIGHT_STOPS: readonly [number, number][] = [
  [5, 0.35],
  [8, 0.45],
  [11, 0.72],
  [14, 1.15],
];

/**
 * Where the long-distance lines of a shared corridor come apart. Up to the
 * start they run as one stripe with a count; by the end each has its own slot.
 * The split is late because from z14 on a corridor with 20-46 lines (Frankfurt,
 * Cologne) draws that many parallel stripes, and they cross every junction and
 * station throat in a different place, which reads as knots and steps.
 */
export const LD_COLLAPSE_START = 15.5;
export const LD_COLLAPSE_END = 16;

export const BUNDLE_SPREAD_STOPS: readonly [number, number][] = [
  [5, 0],
  [6, 0.08],
  [7.2, 0.14],
  [8, 0.55],
  [11, 1.0],
  [14, 1.55],
];

/** A zoom-keyed factor table, read the way MapLibre reads an `interpolate`. */
export function factorAt(stops: readonly [number, number][], zoom: number): number {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, f0] = stops[i - 1],
      [z1, f1] = stops[i];
    if (zoom <= z1) return f0 + ((f1 - f0) * (zoom - z0)) / (z1 - z0);
  }
  return stops[stops.length - 1][1];
}

/** The bundle spread factor at a zoom, read off the same table the bands use. */
export const spreadAt = (zoom: number): number => factorAt(BUNDLE_SPREAD_STOPS, zoom);

/**
 * The effective bundle spread MapLibre paints for a composite `line-offset`
 * expression at `zoom`: evaluated at `floor(zoom)` and `floor(zoom) + 1`, then
 * linearly interpolated across the integer zoom bucket.
 */
export function paintedSpreadAt(zoom: number): number {
  const lower = Math.floor(zoom);
  const fraction = zoom - lower;
  return spreadAt(lower) * (1 - fraction) + spreadAt(lower + 1) * fraction;
}

/**
 * How much wider the white casing under the selected line is than the line
 * itself - the widest thing any route feature paints.
 */
export const HIGHLIGHT_FACTOR = 2.1;

/**
 * How far, in screen pixels, the painted edge of a route band can sit from the
 * geometry it was built from: its `line-offset`, plus half the widest stroke
 * drawn over it.
 *
 * This is what a vector tile has to be buffered by. MapLibre stencil-clips
 * each tile's lines to the tile's own square, and only then moves them
 * sideways, in the vertex shader. So a band whose slot carries it over the
 * edge is cut at the edge, and the tile on the other side - which holds only
 * its own geometry, not the stretch whose band lands there - has nothing to
 * put in its place. A line crossing an edge at a shallow angle to the offset
 * then loses everything from the crossing until its own geometry is this far
 * clear of the edge, which on a nearly straight corridor is hundreds of metres
 * of missing line ending in a round cap in open country.
 *
 * Giving every tile this much of its neighbours' geometry closes it: whichever
 * tile the band lands in also holds the geometry it was offset from.
 */
export function bandReachPx(zoom: number, maxAbsOffset: number): number {
  const widestPt = Math.max(...MODES.map((m) => MODE_SPECS[m].weightPt));
  const halfStroke =
    (widestPt * PT_TO_PX * factorAt(LINE_WEIGHT_STOPS, zoom) * HIGHLIGHT_FACTOR) / 2;
  return Math.abs(maxAbsOffset) * BUNDLE_PITCH_PX * spreadAt(zoom) + halfStroke;
}

/**
 * `bandReachPx` as a tippecanoe `--buffer`, for a build whose widest band sits
 * `maxAbsOffset` pitches off its alignment.
 *
 * A buffer unit is a 256th of a tile, and a tile is 512 px across when drawn
 * at its own zoom - so one unit buys 2 px there, and overzooming only makes it
 * wider. Both curves above are flat from z14, so z14 is the widest reach any
 * tile can be asked for however far `--extend-zooms-if-still-dropping` runs,
 * and sizing for it covers every zoom in the archive.
 */
export const TILE_BUFFER_REFERENCE_ZOOM = 14;
export const TILE_BUFFER_PX_PER_UNIT = 512 / 256;

export function tileBufferUnits(maxAbsOffset: number): number {
  return Math.ceil(bandReachPx(TILE_BUFFER_REFERENCE_ZOOM, maxAbsOffset) / TILE_BUFFER_PX_PER_UNIT);
}

/**
 * Which stops are drawn at which zoom.
 *
 * A geographic map cannot do what the reference poster does - draw every stop
 * at every scale - because at national zoom Germany's 20,830 stations are one
 * grey smear. So stops are ranked once, in the pipeline, and each rank earns
 * its way onto the map at the zoom where there is room for it:
 *
 *   0  long-distance calls and the larger Hauptbahnhöfe - the places a map of
 *      the whole country is *for*. ~400 of them nationally.
 *   1  interchanges: three or more lines, more than one mode, or an Hbf - and
 *      coach stops of their own, which are intercity points and few.
 *   2  every other heavy-rail, S-Bahn and U-Bahn halt.
 *   3  tram-only stops, which outnumber rail stations by an order of magnitude.
 *
 * `mark` is the zoom the symbol appears at, `label` the zoom its name does -
 * always later, because a name costs perhaps ten times the space a mark does.
 * The pipeline writes the same table into the tiles, a tiling pass per tier, so
 * a rank-3 stop is not merely hidden at z8, it is not in the tile at all.
 */
export interface StopTier {
  rank: number;
  mark: number;
  label: number;
}

export const STOP_TIERS: readonly StopTier[] = [
  { rank: 0, mark: 6, label: 8 },
  { rank: 1, mark: 9, label: 10 },
  { rank: 2, mark: 11, label: 12 },
  { rank: 3, mark: 12, label: 13.5 },
  { rank: 4, mark: 13, label: 14 },
];

/** The tier table keyed by rank. */
export const STOP_TIER_BY_RANK: Record<number, StopTier> = Object.fromEntries(
  STOP_TIERS.map((t) => [t.rank, t]),
);

/**
 * The zoom a tier's marks are tiled from, and the file they are written to.
 *
 * This pair is the whole contract between build.ts and tiles.sh: the marks are
 * tiled one pass per tier, and each pass reads the zoom it is gated at back out
 * of the file's own name. So the zoom has to be a whole number - it is going to
 * be a `--minimum-zoom` - and the name has to keep matching the glob tiles.sh
 * collects the passes with.
 */
export const markTileZoom = (rank: number): number => Math.floor(STOP_TIER_BY_RANK[rank].mark);

export const markTileFile = (zoom: number): string => `stopmarks-z${zoom}.geojsonl`;

/**
 * Which tier a stop belongs to. Deliberately built from what the map already
 * knows - the lines calling and the name - rather than from passenger figures,
 * which OSM does not carry and which no open source publishes for all 5,400
 * German stations.
 *
 * The one name test that earns its place is Hbf: a German Hauptbahnhof is the
 * town's principal station by definition, and a two-line Hbf is still the stop
 * a map of the region should show before the halt one street over.
 */
export function stopRank(modes: readonly Mode[], lineCount: number, major: boolean): number {
  if (modes.length > 0 && modes.every(isBusMode)) return 4;
  // Local bus lines snapped onto a rail/tram station should not inflate its
  // rail rank (e.g. turning a tram stop into a z9 interchange).
  const railModes = modes.filter((m) => !isBusMode(m));
  if (railModes.length > 0 && railModes.every((m) => m === 'tram')) return 3;
  // A coach stop of its own - a ZOB, an airport forecourt - is not a railway
  // station and is not ranked as one. But there are a few hundred of them and
  // every one is an intercity point, so it comes in with the interchanges
  // rather than waiting for the zoom the local halts appear at. It is drawn in
  // the quieter of the two label colours all the same; see `coachOnly`.
  if (railModes.length > 0 && railModes.every((m) => m === 'coach')) return 1;
  const heavyRail = railModes.some(
    (m) => m === 'longdistance' || m === 'regional' || m === 'suburban',
  );
  if (railModes.includes('longdistance') || (heavyRail && major && lineCount >= 3)) return 0;
  if (lineCount >= 3 || major || railModes.length >= 2) return 1;
  return 2;
}

/**
 * The MapLibre style, built to match the LNVG Streckenfahrplan.
 *
 * Three things carry the look across from the poster to a geographic map:
 *   1. the extracted colour palette (shared/lnvg.ts)
 *   2. the three-step line-weight hierarchy
 *   3. parallel bundling - routes sharing a corridor draw as adjacent bands,
 *      using the `offset` ordinal precomputed by the pipeline
 *
 * Each mode gets its own layer so the mode filter is a visibility toggle and
 * the draw order (coach at the bottom, long-distance on top, with tram above
 * suburban so wide S-Bahn bundles cannot hide tram loops) is explicit.
 */

import type {
  StyleSpecification,
  LayerSpecification,
  ExpressionSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import {
  BUNDLE_PITCH_PX,
  LD_COLLAPSE_END,
  BUNDLE_SPREAD_STOPS,
  HIGHLIGHT_FACTOR,
  LINE_WEIGHT_STOPS,
  LNVG,
  MODES,
  MODE_SPECS,
  PT_TO_PX,
  STOP_TIERS,
  factorAt,
  isBusMode,
  spreadAt,
  type Mode,
} from '../shared/lnvg.ts';
import {
  PILL_IMAGE_PREFIX,
  MUTED_PILL_IMAGE_PREFIX,
  PILL_PITCH,
  PILL_THICKNESS,
  PILL_STROKE,
  pillLength,
} from './stopmarks.ts';
import { t } from './strings.ts';
import type { ClosureBand } from '../shared/closures.ts';

export const FONT_REGULAR = ['IBM Plex Sans Regular'];
export const FONT_MEDIUM = ['IBM Plex Sans Medium'];
export const FONT_BOLD = ['IBM Plex Sans Bold'];

/**
 * Line width in px for a reference weight given in points.
 *
 * MapLibre requires `zoom` to be the input of a *top-level* interpolate, so the
 * scaling factor is baked into each stop's output rather than multiplied around
 * the interpolate. Both curves live in shared/lnvg.ts, because the tile build
 * sizes its buffer off them - see `bandReachPx`.
 */
const scaled = (pt: number, multiplier = 1): ExpressionSpecification =>
  [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...LINE_WEIGHT_STOPS.flatMap(([z, f]) => [z, pt * PT_TO_PX * f * multiplier]),
  ] as ExpressionSpecification;

/**
 * Perpendicular displacement for one band of a bundle. `offset` is a centred
 * ordinal so a bundle straddles the true alignment: whole numbers for an
 * odd-sized bundle, half pitches for an even one. 1.02 leaves a hairline
 * between bands.
 *
 * A data expression inside the stop outputs is allowed; only `zoom` itself is
 * constrained to the top level.
 */
const offsetStops = (frame: 'collapsed' | 'expanded'): ExpressionSpecification =>
  [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...BUNDLE_SPREAD_STOPS.flatMap(([z, spread]) => [
      z,
      [
        '*',
        frame === 'expanded'
          ? ['get', 'offset']
          : ['coalesce', ['get', 'offsetC'], ['get', 'offset']],
        BUNDLE_PITCH_PX * spread,
      ],
    ]),
  ] as ExpressionSpecification;

/**
 * Every mode keeps its compact-frame slot up to `LD_COLLAPSE_END` and hands
 * over to an expanded-frame copy there. MapLibre evaluates data-driven
 * `line-offset` expressions at whole zoom levels and interpolates linearly
 * between them, so blending `offsetC -> offset` on a single layer slides local
 * bands across the corridor throughout z15–16 while stop marks, badges, and
 * collapsed long-distance bands stay in the compact frame.
 */
const collapsedBandOffset = offsetStops('collapsed');
const expandedBandOffset = offsetStops('expanded');

/**
 * Route layers come in compact and expanded pairs: the plain id draws the
 * compact frame up to `LD_COLLAPSE_END`, and the copy with this suffix draws
 * the expanded frame from `LD_COLLAPSE_END` upward, matching stop marks and
 * badges at every fractional zoom.
 */
export const LD_EXPANDED_SUFFIX = '-x';
export const hasExpandedCopy = (_mode: Mode): boolean => true;

/**
 * Selection emphasis expressed as paint expressions rather than feature-state:
 * there are thousands of route features, and swapping one expression per layer
 * is far cheaper than setting state on each of them. Hover is the opposite case
 * and does use feature-state; see the hover layers below.
 */
export function selectionOpacity(
  selected: string | null,
  base = 1,
  dimmed = 0.1,
): number | ExpressionSpecification {
  return selected ? ['case', ['==', ['get', 'line'], selected], base, dimmed] : base;
}

/** Correct compositing of coincident strokes using the tile's corridor count.
 * The count includes operators hidden by filters, so a partially filtered band
 * may appear fainter until the expanded copy takes over at `LD_COLLAPSE_END`. */
export function collapsedOpacity(
  opacity: number | ExpressionSpecification,
): ExpressionSpecification {
  return [
    'case',
    ['>=', ['coalesce', ['get', 'ldCount'], 0], 3],
    ['-', 1, ['^', ['-', 1, opacity], ['/', 1, ['get', 'ldCount']]]],
    opacity,
  ];
}

/** Visible for the selected line - used for the white lift-off casing. */
export function highlightOpacity(selected: string | null): number | ExpressionSpecification {
  return selected ? ['case', ['==', ['get', 'line'], selected], 1, 0] : 0;
}

/** Both hover dimming and the handoff to live zoom geometry must be instantaneous. */
const INSTANT_LINE_PAINT = {
  'line-opacity-transition': { duration: 0 },
  'line-width-transition': { duration: 0 },
};

const NOT_TAPER: ExpressionSpecification = ['!=', ['coalesce', ['get', 'taper'], 0], 1];

/** Match the taper geometry to the route layer's slot frame. */
export function taperFrame(mode: Mode, frame: 'compact' | 'expanded'): ExpressionSpecification {
  const match: ExpressionSpecification = ['==', ['get', 'mode'], mode];
  if (!hasExpandedCopy(mode)) return match;
  return ['all', match, ['in', ['get', 'frame'], ['literal', [frame, 'both']]]];
}

/**
 * Below this zoom a hover draws no copy of the line of its own, and the app
 * does not dim the network around it either (the dim only makes sense when
 * the hovered line is redrawn over it): the tooltip and the pointer are the
 * feedback. The halo and round caps need a second set of geometry in every
 * tile, and the
 * tiles of a metropolitan region at z9 or z10 are the most expensive there are
 * to parse: not worth it for lines a few pixels wide.
 */
export const HOVER_OVERLAY_MINZOOM = 11;

/**
 * One invisible layer that exists to be queried: every route in view, once,
 * whatever the filters say. The legend counts lines and operators off it, which
 * has to keep working for a mode or operator the reader has switched off, or
 * the switch could not be undone from the list. It used to be six highlight
 * layers, each a full copy of its mode's geometry with a per-feature offset.
 */
/** Vector tile source holding routes for `mode`. */
const routeSource = (mode: Mode): 'rail' | 'bus' => (isBusMode(mode) ? 'bus' : 'rail');

function countLayer(): LayerSpecification[] {
  return [
    {
      id: 'route-count',
      type: 'line',
      source: 'rail',
      'source-layer': 'routes',
      filter: NOT_TAPER,
      layout: { 'line-join': 'bevel' },
      paint: { 'line-width': 1, 'line-opacity': 0 },
    },
    {
      id: 'bus-route-count',
      type: 'line',
      source: 'bus',
      'source-layer': 'routes',
      minzoom: 10,
      filter: NOT_TAPER,
      layout: { 'line-join': 'bevel' },
      paint: { 'line-width': 1, 'line-opacity': 0 },
    },
  ];
}

/**
 * Paint order for route bands. Tram sits above suburban: a 27-line S-Bahn and
 * regional bundle fans far enough to cover tram arches running beside it, and
 * trams kept underneath read as cut off. Regional and long-distance stay on top.
 */
const ROUTE_PAINT_ORDER: Record<Mode, number> = {
  bus: MODE_SPECS.bus.order,
  coach: MODE_SPECS.coach.order,
  bustrunk: MODE_SPECS.bustrunk.order,
  subway: MODE_SPECS.subway.order,
  suburban: MODE_SPECS.suburban.order,
  tram: MODE_SPECS.suburban.order + 5,
  regional: MODE_SPECS.regional.order,
  longdistance: MODE_SPECS.longdistance.order,
};

export const casingFactor = (mode: Mode) => (mode === 'longdistance' ? 1.28 : 1.34);

function routeLayers(hoverCapable: boolean): LayerSpecification[] {
  // Higher-order modes are appended last and paint on top.
  const ordered = [...MODES].sort((a, b) => ROUTE_PAINT_ORDER[a] - ROUTE_PAINT_ORDER[b]);

  // Draw each mode's casing just beneath its bands, in mode order.
  const casings: LayerSpecification[][] = ordered.map((mode: Mode): LayerSpecification[] => {
    const spec = MODE_SPECS[mode];
    const basePaint = {
      'line-color':
        mode === 'regional'
          ? ([
              'case',
              ['==', ['get', 'textColour'], '#000000'],
              '#777777',
              LNVG.white,
            ] as ExpressionSpecification)
          : LNVG.white,
      'line-width': scaled(spec.weightPt, casingFactor(mode)),
      'line-opacity': selectionOpacity(null, 0.85, 0.08),
      ...INSTANT_LINE_PAINT,
    };
    const minzoom = mode === 'regional' ? 6 : Math.max(spec.minzoom, 7.2);
    const layout = { 'line-cap': 'round', 'line-join': 'miter', 'line-miter-limit': 2 } as const;
    const split = hasExpandedCopy(mode);
    const src = routeSource(mode);
    return [
      {
        id: `route-${mode}-casing`,
        type: 'line',
        source: src,
        'source-layer': 'routes',
        minzoom,
        ...(split ? { maxzoom: LD_COLLAPSE_END } : {}),
        filter: ['all', ['==', ['get', 'mode'], mode], NOT_TAPER],
        // Miter joins avoid MapLibre's round/bevel line-offset extrusion blobs
        // at tight switch kinks and cut vertex triangulation work on wide bundles.
        layout,
        paint: { ...basePaint, 'line-offset': collapsedBandOffset },
      },
      ...(split
        ? [
            {
              id: `route-${mode}${LD_EXPANDED_SUFFIX}-casing`,
              type: 'line',
              source: src,
              'source-layer': 'routes',
              minzoom: Math.max(minzoom, LD_COLLAPSE_END),
              filter: ['all', ['==', ['get', 'mode'], mode], NOT_TAPER],
              layout,
              paint: {
                ...basePaint,
                'line-offset': expandedBandOffset,
              },
            } satisfies LayerSpecification,
          ]
        : []),
      {
        id: `taper-${mode}-casing`,
        type: 'line',
        source: 'smooth-tapers',
        minzoom,
        ...(split ? { maxzoom: LD_COLLAPSE_END } : {}),
        filter: taperFrame(mode, 'compact'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: basePaint,
      },
      ...(split
        ? [
            {
              id: `taper-${mode}${LD_EXPANDED_SUFFIX}-casing`,
              type: 'line',
              source: 'smooth-tapers',
              minzoom: Math.max(minzoom, LD_COLLAPSE_END),
              filter: taperFrame(mode, 'expanded'),
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: basePaint,
            } satisfies LayerSpecification,
          ]
        : []),
    ];
  });

  const bands: LayerSpecification[][] = ordered.map((mode: Mode): LayerSpecification[] => {
    const spec = MODE_SPECS[mode];
    const strokePaint = {
      'line-color': ['get', 'colour'] as ExpressionSpecification,
      'line-width': scaled(spec.weightPt),
      'line-opacity': selectionOpacity(null),
      ...INSTANT_LINE_PAINT,
      // Only a mode that does not run on rails carries one; see MODE_SPECS.
      ...(spec.dash ? { 'line-dasharray': [...spec.dash] } : {}),
    };
    const layout = { 'line-cap': 'round', 'line-join': 'miter', 'line-miter-limit': 2 } as const;
    const split = hasExpandedCopy(mode);
    const src = routeSource(mode);
    return [
      {
        id: `route-${mode}`,
        type: 'line',
        source: src,
        'source-layer': 'routes',
        minzoom: spec.minzoom,
        ...(split ? { maxzoom: LD_COLLAPSE_END } : {}),
        filter: ['all', ['==', ['get', 'mode'], mode], NOT_TAPER],
        layout,
        paint: { ...strokePaint, 'line-offset': collapsedBandOffset },
      },
      ...(split
        ? [
            {
              id: `route-${mode}${LD_EXPANDED_SUFFIX}`,
              type: 'line',
              source: src,
              'source-layer': 'routes',
              minzoom: Math.max(spec.minzoom, LD_COLLAPSE_END),
              filter: ['all', ['==', ['get', 'mode'], mode], NOT_TAPER],
              layout,
              paint: {
                ...strokePaint,
                'line-offset': expandedBandOffset,
              },
            } satisfies LayerSpecification,
          ]
        : []),
      {
        id: `taper-${mode}`,
        type: 'line',
        source: 'smooth-tapers',
        minzoom: spec.minzoom,
        ...(split ? { maxzoom: LD_COLLAPSE_END } : {}),
        filter: taperFrame(mode, 'compact'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: strokePaint,
      },
      ...(split
        ? [
            {
              id: `taper-${mode}${LD_EXPANDED_SUFFIX}`,
              type: 'line',
              source: 'smooth-tapers',
              minzoom: Math.max(spec.minzoom, LD_COLLAPSE_END),
              filter: taperFrame(mode, 'expanded'),
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: strokePaint,
            } satisfies LayerSpecification,
          ]
        : []),
    ];
  });

  // Round-capped copies of the highlight and stroke, shown only for the selected
  // line. While a selection dims the network the main layers switch to butt caps
  // so translucent caps cannot stack into knots, but the focused line stays
  // opaque and needs round caps to keep its seams closed. The app sets the
  // filter and visibility; nothing matches until it does.
  //
  // The hover copies look the same but are driven by feature-state: changing a
  // filter or a layout property re-parses every rail tile, far too slow to do
  // under a moving pointer. Their filter and layout never change, and the app
  // only sets their width, which is zero (and so not drawn) until a hover.
  const overlay = (mode: Mode, kind: 'focus' | 'hover') => {
    const spec = MODE_SPECS[mode];
    const hover = kind === 'hover';
    const layout = {
      'line-cap': 'round',
      'line-join': 'round',
      visibility: hover ? 'visible' : 'none',
    } as const;
    // The offset copies need the same miter joins as the layers they redraw.
    const offsetLayout = { ...layout, 'line-join': 'miter', 'line-miter-limit': 2 } as const;
    const none: ExpressionSpecification = ['==', ['get', 'line'], ''];
    const routeFilter: ExpressionSpecification = hover
      ? ['all', ['==', ['get', 'mode'], mode], NOT_TAPER]
      : none;
    const opacity: number | ExpressionSpecification = hover
      ? ['case', ['boolean', ['feature-state', 'hover'], false], 1, 0]
      : 0;
    const width = (factor?: number) =>
      hover
        ? { 'line-width': 0, 'line-width-transition': { duration: 0 } }
        : { 'line-width': scaled(spec.weightPt, factor), 'line-width-transition': { duration: 0 } };
    const highlightPaint = {
      'line-color': [
        'case',
        ['==', ['get', 'textColour'], '#000000'],
        '#555555',
        LNVG.white,
      ] as ExpressionSpecification,
      ...width(HIGHLIGHT_FACTOR),
      'line-opacity': opacity,
    };
    const strokePaint = {
      'line-color': ['get', 'colour'] as ExpressionSpecification,
      ...width(),
      'line-opacity': opacity,
      ...(spec.dash ? { 'line-dasharray': [...spec.dash] } : {}),
    };
    const baseMinzoom = hover ? Math.max(spec.minzoom, HOVER_OVERLAY_MINZOOM) : spec.minzoom;
    const src = routeSource(mode);
    const frameOverlay = (frame: 'compact' | 'expanded') => {
      const compact = frame === 'compact';
      const suffix = compact ? '' : LD_EXPANDED_SUFFIX;
      const minzoom = compact ? baseMinzoom : Math.max(baseMinzoom, LD_COLLAPSE_END);
      const zoomBounds = compact ? { maxzoom: LD_COLLAPSE_END } : {};
      const offset = compact ? collapsedBandOffset : expandedBandOffset;
      const taperFilter = hover ? taperFrame(mode, frame) : none;
      return {
        routeHighlight: {
          id: `route-${mode}${suffix}-${kind}-highlight`,
          type: 'line',
          source: src,
          'source-layer': 'routes',
          minzoom,
          ...zoomBounds,
          filter: routeFilter,
          layout: offsetLayout,
          paint: { ...highlightPaint, 'line-offset': offset },
        },
        taperHighlight: {
          id: `taper-${mode}${suffix}-${kind}-highlight`,
          type: 'line',
          source: 'smooth-tapers',
          minzoom,
          ...zoomBounds,
          filter: taperFilter,
          layout,
          paint: highlightPaint,
        },
        routeStroke: {
          id: `route-${mode}${suffix}-${kind}`,
          type: 'line',
          source: src,
          'source-layer': 'routes',
          minzoom,
          ...zoomBounds,
          filter: routeFilter,
          layout: offsetLayout,
          paint: { ...strokePaint, 'line-offset': offset },
        },
        taperStroke: {
          id: `taper-${mode}${suffix}-${kind}`,
          type: 'line',
          source: 'smooth-tapers',
          minzoom,
          ...zoomBounds,
          filter: taperFilter,
          layout,
          paint: strokePaint,
        },
      } satisfies Record<string, LayerSpecification>;
    };
    return [frameOverlay('compact'), frameOverlay('expanded')];
  };

  // MapLibre rebuilds tile clipping masks on each source switch, even for
  // hidden or zero-width layers. Each overlay shows only one line at a time,
  // so batch modes by source and zoom frames together, keeping halos below ink.
  function overlays(kind: 'focus' | 'hover'): LayerSpecification[] {
    const bySourceOrder = [
      ...ordered.filter((m) => isBusMode(m)),
      ...ordered.filter((m) => !isBusMode(m)),
    ];
    const frames = bySourceOrder.flatMap((mode) => overlay(mode, kind));
    return [
      ...frames.map((f) => f.routeHighlight),
      ...frames.map((f) => f.taperHighlight),
      ...frames.map((f) => f.routeStroke),
      ...frames.map((f) => f.taperStroke),
    ];
  }

  return [
    ...ordered.flatMap((_, i) => [...casings[i], ...bands[i]]),
    ...countLayer(),
    ...overlays('focus'),
    ...(hoverCapable ? overlays('hover') : []),
  ];
}

/** Minimum route segment length (metres) that may carry a line-number badge at z13+. */
const MIN_BADGE_SEGMENT_M = 180;

/**
 * Zoom-scaled minimum segment length for line badges. At z9–z12 a 180 m segment
 * is only 1–7 px long and can never fit a ~30 px badge, so filtering unplaceable
 * short segments before SymbolBucket runs avoids wasted glyph shaping and line
 * placement work in dense urban tiles without dropping visible badges.
 */
const MIN_BADGE_SEGMENT_BY_ZOOM: ExpressionSpecification = [
  'step',
  ['zoom'],
  1600,
  10,
  900,
  11,
  500,
  12,
  260,
  13,
  MIN_BADGE_SEGMENT_M,
];

export function routeBadgeFilter(modes: readonly Mode[]): ExpressionSpecification {
  return [
    'all',
    NOT_TAPER,
    [
      'any',
      ['!=', ['get', 'mode'], 'longdistance'],
      ['<', ['coalesce', ['get', 'ldCount'], 0], 3],
      ['>=', ['zoom'], LD_COLLAPSE_END],
    ],
    ['!=', ['coalesce', ['get', 'taperFallback'], 0], 1],
    ['has', 'ref'],
    ['!=', ['get', 'ref'], ''],
    ['>=', ['coalesce', ['get', 'lenM'], 99999], MIN_BADGE_SEGMENT_BY_ZOOM],
    [
      'any',
      ...modes.map((mode): ExpressionSpecification => [
        'all',
        ['==', ['get', 'mode'], mode],
        ['>=', ['zoom'], MODE_SPECS[mode].minzoom],
      ]),
    ],
  ] as ExpressionSpecification;
}

/**
 * Outer stop of the data-driven offset expressions (`text-offset` on badges and
 * `icon-offset` on station bars). Both offsets are linear in the slot, so one
 * `interpolate` with a stop at each end gives every slot between them exactly;
 * beyond the ends MapLibre holds the end value. The stops are far outside any
 * corridor (the widest drawn mark sits about 41 bands out), so nothing reaches
 * them. A table with one entry per half-band said the same thing in a style
 * three and a half times the size.
 */
const HALF_BANDS = 1000;

// Symbol layout expressions use array literals, so quantise half-band slots and
// zoom buckets. Text offsets are in ems and line placement uses the y axis.
// Sample at the midpoint of each spreading zoom bucket (`z + 0.5` below z14,
// where spread and text-size flatten) to halve the maximum drift between the
// tile-baked layout offset and the continuously spreading route bands.
const badgeOffsetFor = (collapsed: boolean | 'auto') =>
  [
    'step',
    ['zoom'],
    ['literal', [0, 0]],
    ...Array.from({ length: 10 }, (_, i) => i + 9).flatMap((z) => {
      const sampleZ = z < 14 ? z + 0.5 : z;
      const textSize = sampleZ < 13 ? 9 + (sampleZ - 9) * 0.75 : 12;
      return [
        z,
        [
          'interpolate',
          ['linear'],
          [
            'round',
            [
              '*',
              [
                'coalesce',
                collapsed === true || (collapsed === 'auto' && z < LD_COLLAPSE_END)
                  ? ['coalesce', ['get', 'offsetC'], ['get', 'offset']]
                  : ['get', 'offset'],
                0,
              ],
              2,
            ],
          ],
          ...[-HALF_BANDS, HALF_BANDS].flatMap((half) => [
            half,
            ['literal', [0, ((half / 2) * BUNDLE_PITCH_PX * spreadAt(sampleZ)) / textSize]],
          ]),
        ],
      ];
    }),
  ] as ExpressionSpecification;

/** Line-number badges: white text on a thick coloured halo reads as a chip. */
function badgeLayer(): LayerSpecification {
  return {
    id: 'route-badges',
    type: 'symbol',
    source: 'rail',
    'source-layer': 'routes',
    minzoom: 9,
    filter: routeBadgeFilter(MODES),
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 9, 320, 12, 200, 14, 160],
      'symbol-sort-key': [
        'match',
        ['get', 'mode'],
        'longdistance',
        0,
        'regional',
        1,
        'suburban',
        2,
        3,
      ],
      'text-field': ['get', 'ref'],
      'text-font': FONT_BOLD,
      'text-size': ['interpolate', ['linear'], ['zoom'], 9, 9, 13, 12],
      'text-padding': 8,
      'text-offset': badgeOffsetFor('auto'),
      'text-allow-overlap': false,
      'text-rotation-alignment': 'map',
      'text-pitch-alignment': 'viewport',
    },
    paint: {
      'text-color': ['coalesce', ['get', 'textColour'], LNVG.white],
      'text-halo-color': ['get', 'colour'] as ExpressionSpecification,
      'text-halo-width': 2.4,
      'text-opacity': selectionOpacity(null),
    },
  };
}

/** Line-number badges for bus routes, reading from the separate `bus` source. */
function busBadgeLayer(): LayerSpecification {
  const base = badgeLayer() as SymbolLayerSpecification;
  return {
    ...base,
    id: 'bus-route-badges',
    source: 'bus',
    minzoom: 10,
    filter: routeBadgeFilter(MODES.filter(isBusMode)),
    layout: {
      ...base.layout,
      'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 10, 320, 12, 220, 14, 180],
      'symbol-sort-key': ['match', ['get', 'mode'], 'bustrunk', 4, 5],
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 9, 13, 11],
      'text-offset': ['literal', [0, 0]],
    },
  };
}

/** Count is the tile's unfiltered corridor total, including hidden operators.
 *  `ldRep` tags a single representative feature per collapsed corridor so
 *  MapLibre builds one badge instead of one per overlapping long-distance line.
 *  Absent `ldRep` defaults to 1 for backward compatibility with older tiles.
 *  Keep this filter zoom-free so MapLibre stays on its fast filter path. */
export function collapsedBadgeFilter(): ExpressionSpecification {
  return [
    'all',
    NOT_TAPER,
    ['==', ['get', 'mode'], 'longdistance'],
    ['>=', ['coalesce', ['get', 'ldCount'], 0], 3],
    ['!=', ['coalesce', ['get', 'taperFallback'], 0], 1],
    ['==', ['coalesce', ['get', 'ldRep'], 1], 1],
    ['>=', ['coalesce', ['get', 'lenM'], MIN_BADGE_SEGMENT_M], MIN_BADGE_SEGMENT_M],
  ];
}

function collapsedBadgeLayer(): LayerSpecification {
  const base = badgeLayer() as SymbolLayerSpecification;
  return {
    ...base,
    id: 'ld-count-badges',
    maxzoom: LD_COLLAPSE_END,
    filter: collapsedBadgeFilter(),
    layout: {
      ...base.layout,
      'text-field': ['to-string', ['get', 'ldCount']],
      'text-offset': badgeOffsetFor(true),
      'text-padding': 12,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
      'symbol-spacing': 400,
    },
  };
}

/**
 * A station carries `lines` - the comma-joined ids of the lines serving it -
 * and an id is `mode|network|ref`, so a substring test for `mode|` is enough to
 * tell which modes stop there without shipping a second property. Without this
 * the stop marks and their names survived a mode being switched off, which left
 * a place like Braunschweig looking untouched when the trams were hidden.
 *
 * On a `stopmarks` feature `lines` is the run *that bar* covers rather than
 * everything the station sees, so switching a mode off takes away the bars that
 * were only ever about that mode and leaves the rest of the station standing.
 */
export function servedByModes(modes: Mode[]): ExpressionSpecification {
  return [
    'any',
    ...modes.map((m) => ['>=', ['index-of', `${m}|`, ['to-string', ['get', 'lines']]], 0]),
  ] as ExpressionSpecification;
}

// ---------------------------------------------------------------------------
// Station marks
//
// The reference poster marks a stop with a bar laid across the bundle, covering
// exactly the lines that call there. That is a far better answer to "can I get
// this train from here?" than a dot beside the corridor, which says a station
// exists and nothing about which of the six bands running past it stop at it.
//
// The bar cannot go on the station node - the node is a building or a car park,
// off to one side of the alignment the bands are drawn on - so the pipeline
// anchors each one on the corridor itself and gives it the band ordinals it
// covers (pipeline/lib/stopmarks.ts). What is left here is arithmetic:
//
//   icon-size   := the bundle's own spread factor at this zoom
//   icon-offset := the bar's centre ordinal, in band pitches
//
// and because MapLibre multiplies the second by the first and rotates it with
// `icon-rotate`, the bar sits on its bands at every zoom without either
// expression knowing about the other. See src/stopmarks.ts.
//
// At low zoom the collapsed spread calls for dots; rank 0 changes to bars
// at z7.4–8, while the other tiers change at z11.
// ---------------------------------------------------------------------------

const INK = '#1a1a1a';
/** For a stop that is on the map but is not a railway station. */
const MUTED_INK = '#5a5a5a';

/** Where the bars start to fade in, and where they have wholly replaced dots. */
const PILL_IN = 10.2;
const PILL_FULL = 11;

/**
 * ...except for the tier a map of the whole country is *for*.
 *
 * Rank 0 - the long-distance calls and the larger Hauptbahnhöfe, 400 stops
 * nationally - is marked from z6, five zooms before anything else. A dot there
 * says a station exists; the bar says a train stops, laid across the corridor
 * at its own angle. That is the difference this map is built on, so rank 0
 * crosses over at z8 and every other tier keeps the z11 changeover, where the
 * stops are dense enough that bars any earlier would be a wall of white.
 */
const PILL_EARLY: Record<number, [number, number]> = { 0: [7.4, 8] };

/** The zooms a tier's bars fade in over: first visible, then dots wholly gone. */
const pillZooms = (rank: number): [number, number] => PILL_EARLY[rank] ?? [PILL_IN, PILL_FULL];

/** Zoom at which the true position of the station itself is finally drawn. */
const TRUE_POSITION_ZOOM = 16;

/**
 * The size a bar is *drawn* at: the bundle spread, floored.
 *
 * Below z8.5 the spread collapses towards zero so that national-scale bundles
 * read as one trunk, and at z7 it is still small - a bar drawn at that would be two
 * pixels thick and two long, which is not a mark, it is a speck. So the size
 * floors at the value that makes a bar exactly as thick as the dot it replaces
 * is wide, and nothing changes size as one becomes the other.
 *
 * The price is that a floored bar is longer than the bands it covers, and it
 * is the right price. At low zoom the bands are close together and nothing on the map
 * is band-accurate, so a bar there cannot be read as naming six lines out of
 * eight; what it can be read as is *a stop on this corridor*, which is what the
 * dot said and is true. Its centre stays honest all the same - see `barCentre`
 * - so the bar is still over the part of the trunk its lines run in.
 */
const PILL_MIN_SIZE = 0.5;

/**
 * The spread table with that floor applied - and with a stop inserted where the
 * true spread crosses it, so that above the crossing the curve *is* the spread
 * again and a bar goes back to covering exactly the bands it names.
 */
const PILL_SIZE_STOPS: [number, number][] = BUNDLE_SPREAD_STOPS.flatMap(([z, f], i) => {
  const prev = BUNDLE_SPREAD_STOPS[i - 1];
  const crossing: [number, number][] =
    prev && prev[1] < PILL_MIN_SIZE && f > PILL_MIN_SIZE
      ? [[prev[0] + ((z - prev[0]) * (PILL_MIN_SIZE - prev[1])) / (f - prev[1]), PILL_MIN_SIZE]]
      : [];
  return [...crossing, [z, Math.max(PILL_MIN_SIZE, f)] as [number, number]];
});

const sizeAt = (zoom: number): number => factorAt(PILL_SIZE_STOPS, zoom);

/** Exact zoom at which a tier's bar icon steps from opacity 0 to 1. */
export const pillVisibleZoom = (rank: number): number => {
  const [from, to] = pillZooms(rank);
  return rank === 0 ? (from + to) / 2 : to;
};

const fadeIn = (rank: number): ExpressionSpecification => [
  'step',
  ['zoom'],
  0,
  pillVisibleZoom(rank),
  1,
];
const fadeOut = (rank: number): ExpressionSpecification => [
  'step',
  ['zoom'],
  1,
  pillVisibleZoom(rank),
  0,
];

/** `icon-size`: the factor the bundle spread uses, once it is big enough. */
const spreadFactor: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  ...PILL_SIZE_STOPS.flatMap(([z, f]) => [z, f]),
] as ExpressionSpecification;

/**
 * The bar's centre, in image pixels along its own long axis.
 *
 * `icon-offset` is an `array<number, 2>` and expressions cannot build an array
 * from a computed value, but `interpolate` can blend two literal ones. The
 * offset is linear in the centre ordinal, so a literal at each end of the range
 * is the whole table (see `HALF_BANDS`).
 */
const centreTable = (ratio: number, collapsed = false) => [
  'interpolate',
  ['linear'],
  ['round', ['*', collapsed ? ['coalesce', ['get', 'midC'], ['get', 'mid']] : ['get', 'mid'], 2]],
  ...[-HALF_BANDS, HALF_BANDS].flatMap((half) => [
    half,
    ['literal', [(half / 2) * PILL_PITCH * ratio, 0]],
  ]),
];

/**
 * ...and where the size has been floored, the offset is divided by exactly as
 * much, because MapLibre multiplies the two: `offset * size` stays the band
 * displacement the spread actually has, so an enlarged bar still has its centre
 * on the band its centre ordinal names. Above the crossing the ratio is 1 and
 * this is the plain table it always was.
 *
 * Stepped on whole zooms rather than interpolated: a data-driven layout
 * property is evaluated once per tile, at
 * that tile's own integer zoom, so a whole-number step changes exactly when the
 * buckets are rebuilt anyway and an interpolate would quantise into a jump.
 *
 * Which leaves one choice to make. A bucket's offset is baked once but is shown
 * across a whole zoom of continuous spreading, so it cannot be right throughout
 * - and the ratio is usually read at the zoom the bucket *ends* at, not the
 * one it starts at. That biases the bar outwards, and outwards is the safe
 * direction: a floored bar is longer than its bands need, so a centre pushed
 * too far out still covers them, while a centre left too far in leaves the
 * outermost band of a wide trunk beyond the end of its own mark. In the z7
 * bucket, the midpoint of the visible fade (z7.7) balances both edges.
 */
const CENTRE_STEPS = [7, 8];
const bucketRatio = (z: number) => spreadAt(z) / sizeAt(z);
const barCentre = [
  'step',
  ['zoom'],
  centreTable(bucketRatio(CENTRE_STEPS[0]), true),
  ...CENTRE_STEPS.flatMap((z) => [z, centreTable(bucketRatio(z === 7 ? 7.7 : z + 1), true)]),
  LD_COLLAPSE_END,
  centreTable(1),
] as unknown as ExpressionSpecification;

const pillImage = (prefix: string): ExpressionSpecification => [
  'step',
  ['zoom'],
  ['concat', prefix, ['to-string', ['round', ['coalesce', ['get', 'spanC'], ['get', 'span']]]]],
  LD_COLLAPSE_END,
  ['concat', prefix, ['to-string', ['round', ['get', 'span']]]],
];

/** Everything that puts a bar on its bands, shared by the two layers that do. */
const barLayout: SymbolLayerSpecification['layout'] = {
  'icon-image': pillImage(PILL_IMAGE_PREFIX),
  'icon-size': spreadFactor,
  'icon-offset': barCentre,
  'icon-rotate': ['get', 'bearing'] as ExpressionSpecification,
  'icon-rotation-alignment': 'map',
  'icon-pitch-alignment': 'map',
  // A stop is the map's anchor and is never dropped for want of room, but it
  // still goes into the collision index, so names step around the bars.
  'icon-allow-overlap': true,
  'icon-ignore-placement': false,
  // Interchanges and Hauptbahnhöfe win what collisions there are.
  'symbol-sort-key': [
    '-',
    0,
    ['+', ['get', 'lineCount'], ['*', 10, ['get', 'major']]],
  ] as ExpressionSpecification,
};

const barPaint: SymbolLayerSpecification['paint'] = {
  'icon-color': LNVG.white,
  'icon-halo-color': INK,
  // Halo width is in screen pixels; scale it with the fill to retain the stroke.
  'icon-halo-width': [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...PILL_SIZE_STOPS.flatMap(([z, f]) => [z, PILL_STROKE * f]),
  ] as ExpressionSpecification,
};

/**
 * How far a name sits from its own bar, in ems.
 *
 * A symbol's text is never collision-tested against its own icon, so a fixed
 * offset that clears a one-line dot is a name lying across an eight-line bar.
 * The clearance is therefore the bar's own half-length - which, being radial,
 * works whichever of the four anchors the placement picks and whichever way the
 * bar is turned. `pillLength` is affine in span, so two stops interpolate it
 * exactly. Below the changeover the mark is a dot and none of this applies.
 */
const LABEL_EM = 12;
const radialEm = (span: number, size: number) => (pillLength(span) * size) / 2 / LABEL_EM + 0.45;

/** Clearance follows the same zoom curve as the bar's size. */
const byLength = (size: number, collapsed: boolean): ExpressionSpecification =>
  [
    'interpolate',
    ['linear'],
    ['number', collapsed ? ['coalesce', ['get', 'spanC'], ['get', 'span']] : ['get', 'span']],
    1,
    radialEm(1, size),
    64,
    radialEm(64, size),
  ] as ExpressionSpecification;

const nameOffset = (rank: number): ExpressionSpecification => {
  const [, full] = pillZooms(rank);
  const stops = new Map<number, number | ExpressionSpecification>();
  if (rank === 1) stops.set(full - 1, 0.9);
  stops.set(full, byLength(sizeAt(full), full < LD_COLLAPSE_END));
  for (const [z, size] of PILL_SIZE_STOPS) {
    if (z > full) stops.set(z, byLength(size, z < LD_COLLAPSE_END));
  }
  if (full < LD_COLLAPSE_END - 1) {
    stops.set(LD_COLLAPSE_END - 1, byLength(sizeAt(LD_COLLAPSE_END - 1), true));
  }
  if (full < LD_COLLAPSE_END) {
    stops.set(LD_COLLAPSE_END, byLength(sizeAt(LD_COLLAPSE_END), false));
  }
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...[...stops.entries()].sort(([a], [b]) => a - b).flatMap(([z, value]) => [z, value]),
  ] as ExpressionSpecification;
};

const CITY_POPULATION_THRESHOLD: ExpressionSpecification = [
  'step',
  ['zoom'],
  500000,
  6,
  250000,
  7,
  100000,
  8,
  50000,
  9,
  20000,
];
const cityVisible = (
  population: ExpressionSpecification,
  isCity: ExpressionSpecification,
): ExpressionSpecification => [
  'all',
  ['<', ['zoom'], 12],
  [
    'any',
    ['>=', population, CITY_POPULATION_THRESHOLD],
    ['all', isCity, ['==', population, 0], ['>=', ['zoom'], 7]],
  ],
];
const stationNameVisible: ExpressionSpecification = [
  '!',
  cityVisible(['coalesce', ['get', 'cityPop'], -1], ['==', ['get', 'cityIsCity'], 1]),
];

const rankIs = (rank: number): ExpressionSpecification => ['==', ['get', 'rank'], rank];

const primary: ExpressionSpecification = ['all', ['==', ['get', 'primary'], 1]];
const compactFrame: ExpressionSpecification = ['!=', ['get', 'frame'], 1];
const expandedFrame: ExpressionSpecification = ['==', ['get', 'frame'], 1];

const dotLayer = (rank: number) => `stop-dots-r${rank}`;
const markLayer = (rank: number) => `stop-marks-r${rank}`;
const labelLayer = (rank: number, eastWest = false) =>
  `stop-labels-r${rank}${eastWest ? '-ew' : ''}`;
const expandedMarkLayer = (rank: number) => `${markLayer(rank)}-x`;
const expandedLabelLayer = (rank: number, eastWest = false) => `${labelLayer(rank, eastWest)}-x`;
const horizontal: ExpressionSpecification = [
  'all',
  ['>=', ['%', ['+', ['%', ['coalesce', ['get', 'bearing'], 0], 180], 180], 180], 45],
  ['<=', ['%', ['+', ['%', ['coalesce', ['get', 'bearing'], 0], 180], 180], 180], 135],
];

/**
 * Layers that carry a station mark, and are therefore what a click on a stop
 * has to be tested against. The name layers are in it because above a tier's
 * label zoom they also draw bars, so include them in hit testing.
 */
export const STOP_MARK_LAYERS: string[] = STOP_TIERS.flatMap((t) => [
  ...(t.mark < pillZooms(t.rank)[1] ? [dotLayer(t.rank)] : []),
  markLayer(t.rank),
  labelLayer(t.rank),
  labelLayer(t.rank, true),
  expandedMarkLayer(t.rank),
  expandedLabelLayer(t.rank),
  expandedLabelLayer(t.rank, true),
]);

/** Station layers and the base filter each one is built with. */
const stationFilters = Object.fromEntries(
  STOP_TIERS.flatMap((t) => [
    ...(t.mark < pillZooms(t.rank)[1]
      ? [
          [
            dotLayer(t.rank),
            ['all', rankIs(t.rank), primary, compactFrame] as ExpressionSpecification,
          ],
        ]
      : []),
    [markLayer(t.rank), ['all', rankIs(t.rank), compactFrame] as ExpressionSpecification],
    [
      labelLayer(t.rank),
      [
        'all',
        rankIs(t.rank),
        primary,
        compactFrame,
        ['!', horizontal],
        stationNameVisible,
      ] as ExpressionSpecification,
    ],
    [
      labelLayer(t.rank, true),
      [
        'all',
        rankIs(t.rank),
        primary,
        compactFrame,
        horizontal,
        stationNameVisible,
      ] as ExpressionSpecification,
    ],
    [
      expandedMarkLayer(t.rank),
      [
        'all',
        rankIs(t.rank),
        t.rank === 4 ? compactFrame : expandedFrame,
      ] as ExpressionSpecification,
    ],
    [
      expandedLabelLayer(t.rank),
      [
        'all',
        rankIs(t.rank),
        primary,
        t.rank === 4 ? compactFrame : expandedFrame,
        ['!', horizontal],
        stationNameVisible,
      ] as ExpressionSpecification,
    ],
    [
      expandedLabelLayer(t.rank, true),
      [
        'all',
        rankIs(t.rank),
        primary,
        t.rank === 4 ? compactFrame : expandedFrame,
        horizontal,
        stationNameVisible,
      ] as ExpressionSpecification,
    ],
  ]),
) as Record<string, ExpressionSpecification>;

export const STATION_FILTERS: Record<string, ExpressionSpecification> = {
  ...stationFilters,
  'station-positions': [
    'all',
    ['>', ['get', 'lineCount'], 0],
    ['==', ['get', 'pill'], 1],
    ['>=', ['coalesce', ['get', 'pillOffsetM'], 99], 10],
  ],
};

function stationLayers(): LayerSpecification[] {
  const layers: LayerSpecification[] = [];

  // Rank still shows through below the changeover: a long-distance stop is a
  // little larger than the interchange beside it, as it is on the poster. Its
  // dot also has three zooms rather than five to grow over, rank 0 becoming a
  // bar at z8, so the ramp is built per tier and ends where that tier's bar
  // starts - meeting the bar's drawn thickness exactly, so the changeover
  // swaps the shape and never the size.
  const dotRadius = (rank: number): ExpressionSpecification => {
    const [, full] = pillZooms(rank);
    const stops: [number, number][] = [[6, rank === 0 ? 1.9 : 1.5]];
    if (full > 9) stops.push([9, rank === 0 ? 2.9 : 2.3]);
    stops.push([full, (PILL_THICKNESS * sizeAt(full)) / 2]);
    return [
      'interpolate',
      ['linear'],
      ['zoom'],
      ...stops.flatMap(([z, r]) => [z, r]),
    ] as ExpressionSpecification;
  };

  // Placement runs from the top layer down, so a tier pushed later is placed
  // earlier and wins its collisions. Ranks therefore go out backwards: rank 0
  // ends up last, which makes it both the first placed and the last painted.
  for (const tier of [...STOP_TIERS].sort((a, b) => b.rank - a.rank)) {
    const [, pillFull] = pillZooms(tier.rank);
    if (tier.mark < pillFull) {
      layers.push({
        id: dotLayer(tier.rank),
        type: 'circle',
        source: 'rail',
        'source-layer': 'stopmarks',
        minzoom: tier.mark,
        maxzoom: pillFull,
        filter: STATION_FILTERS[dotLayer(tier.rank)],
        paint: {
          'circle-radius': dotRadius(tier.rank),
          'circle-color': LNVG.white,
          'circle-stroke-color': INK,
          'circle-stroke-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            0.7,
            pillFull,
            1.5,
          ] as ExpressionSpecification,
          'circle-opacity': fadeOut(tier.rank),
          'circle-stroke-opacity': fadeOut(tier.rank),
        },
      });
    }

    // Every bar of the tier. Below the changeover it is invisible and the dots
    // above are what is seen. It keeps drawing above the label zoom too, because
    // a junction has a bar per corridor and only one carries the name.
    //
    // The compact and expanded frames can order long-distance lines
    // differently, so each frame has its own mark features and its own band of
    // zooms: the compact layers stop at LD_COLLAPSE_END and the expanded copies
    // take over there, rather than one feature stretching a span across both.
    const muted = tier.rank >= 3;
    const stopSource = tier.rank === 4 ? 'bus' : 'rail';
    const mutedScale = tier.rank === 4 ? 0.78 : 0.85;
    const addBarLayers = (compact: boolean) => {
      const markId = compact ? markLayer(tier.rank) : expandedMarkLayer(tier.rank);
      const labelId = (eastWest: boolean) =>
        compact ? labelLayer(tier.rank, eastWest) : expandedLabelLayer(tier.rank, eastWest);
      const markMinzoom = Math.max(tier.mark, pillVisibleZoom(tier.rank));
      const minzoom = compact ? markMinzoom : Math.max(markMinzoom, LD_COLLAPSE_END);
      const labelMinzoom = compact ? tier.label : Math.max(tier.label, LD_COLLAPSE_END);
      const zoomBounds = compact ? { maxzoom: LD_COLLAPSE_END } : {};

      layers.push({
        id: markId,
        type: 'symbol',
        source: stopSource,
        'source-layer': 'stopmarks',
        minzoom,
        ...zoomBounds,
        filter: STATION_FILTERS[markId],
        layout: muted
          ? {
              ...barLayout,
              'icon-image': pillImage(MUTED_PILL_IMAGE_PREFIX),
              'icon-size': [
                'interpolate',
                ['linear'],
                ['zoom'],
                ...PILL_SIZE_STOPS.flatMap(([z, f]) => [z, f * mutedScale]),
              ],
              'icon-offset': [
                'step',
                ['zoom'],
                centreTable(1 / mutedScale, true),
                LD_COLLAPSE_END,
                centreTable(1 / mutedScale),
              ] as unknown as ExpressionSpecification,
            }
          : barLayout,
        paint: {
          ...barPaint,
          ...(muted ? { 'icon-halo-color': MUTED_INK } : {}),
          'icon-opacity': fadeIn(tier.rank),
        },
      });

      // ...and, over the top of one of them, that same bar again with its name
      // attached. Drawn twice deliberately: a name is only ever kept off its own
      // bar by being placed *with* it, as one symbol, and the second copy of an
      // opaque white bar in the same place at the same size is invisible.
      for (const eastWest of [false, true]) {
        const layerId = labelId(eastWest);
        layers.push({
          id: layerId,
          type: 'symbol',
          source: stopSource,
          'source-layer': 'stopmarks',
          minzoom: labelMinzoom,
          ...zoomBounds,
          filter: STATION_FILTERS[layerId],
          layout: {
            ...barLayout,
            ...(muted
              ? {
                  'icon-image': pillImage(MUTED_PILL_IMAGE_PREFIX),
                  'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    ...PILL_SIZE_STOPS.flatMap(([z, f]) => [z, f * mutedScale]),
                  ] as ExpressionSpecification,
                  'icon-offset': [
                    'step',
                    ['zoom'],
                    centreTable(1 / mutedScale, true),
                    LD_COLLAPSE_END,
                    centreTable(1 / mutedScale),
                  ] as unknown as ExpressionSpecification,
                }
              : {}),
            'text-field': ['get', 'name'],
            'text-font': muted ? FONT_REGULAR : FONT_MEDIUM,
            'text-size': muted
              ? tier.rank === 4
                ? 10.5
                : 11
              : (['interpolate', ['linear'], ['zoom'], 9, 10, 14, 13] as ExpressionSpecification),
            'text-variable-anchor': eastWest
              ? ['top', 'bottom', 'left', 'right']
              : ['left', 'right', 'top', 'bottom'],
            'text-padding': tier.rank === 0 ? 8 : 2,
            'text-radial-offset': nameOffset(tier.rank),
            'text-justify': 'auto',
            // A name that cannot be fitted is dropped; the stop it belongs to is
            // not. Losing the mark would be losing the fact that there is a stop.
            'text-optional': true,
          },
          paint: {
            ...barPaint,
            ...(muted ? { 'icon-halo-color': MUTED_INK } : {}),
            'icon-opacity': fadeIn(tier.rank),
            // Trams get the quieter colour by tier; a coach bay of its own gets it
            // by being one, wherever it has been ranked. It is not a railway
            // station and is not named as loudly as one.
            'text-color': muted
              ? MUTED_INK
              : ([
                  'case',
                  ['==', ['get', 'coachOnly'], 1],
                  MUTED_INK,
                  INK,
                ] as ExpressionSpecification),
            'text-halo-color': LNVG.white,
            'text-halo-width': 1.8,
          },
        });
      }
    };
    addBarLayers(true);
    addBarLayers(false);
  }

  // --- and, at last, where the station actually is --------------------------
  // Held back to the zoom at which the difference is a fact about the place
  // rather than noise: which side of the tracks the entrance is on, how far the
  // platforms run. A hollow ring, so it reads as a position and not as a stop.
  layers.push({
    id: 'station-positions',
    type: 'circle',
    source: 'rail',
    'source-layer': 'stations',
    minzoom: TRUE_POSITION_ZOOM,
    filter: STATION_FILTERS['station-positions'],
    paint: {
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['zoom'],
        TRUE_POSITION_ZOOM,
        2.4,
        18,
        4,
      ] as ExpressionSpecification,
      'circle-opacity': 0,
      'circle-stroke-color': INK,
      'circle-stroke-width': 1.3,
      'circle-stroke-opacity': [
        'interpolate',
        ['linear'],
        ['zoom'],
        TRUE_POSITION_ZOOM,
        0.35,
        TRUE_POSITION_ZOOM + 0.6,
        0.8,
      ] as ExpressionSpecification,
    },
  });

  return layers;
}

// ---------------------------------------------------------------------------
// Construction closures
//
// These are an overlay, not part of the network: they sit above the route bands
// so they can be seen against them, and below the stations, which are the map's
// anchors and must not be buried under a possession.
//
// The mark is a hazard stripe - a dark line with the reference palette's yellow
// dashed over it - rather than another coloured band. It has to read as "not a
// service" at a glance, and every solid colour on this map already means a line
// of some kind. Keep it on the true alignment: closure features do not carry
// the rendered bundle's extent or orientation, so an offset can cover a lane.
// ---------------------------------------------------------------------------

/** The first zoom that draws a closure, and the first whose tiles hold them. */
export const CLOSURE_MINZOOM = 6;

/**
 * The three families the overlay draws, each with its own mark.
 *
 * A full closure and a line down to one track used to share a tier and drew
 * identically, which flattened the one distinction a reader actually acts on:
 * no trains at all, versus trains at a fraction of the capacity. They are split
 * here and told apart by how much of the corridor the hazard covers - the whole
 * width for a closure, one side of it for single-track, which is what the
 * restriction literally is.
 *
 * The rest - a timetable deviation, a few minutes of extra running time, an
 * unspecified restriction - is real but minor, and the 1,900 of them in an
 * ordinary day's feed, drawn across Germany at national zoom, would bury the
 * network they annotate. They wait until the view is close enough for them to
 * be about somewhere.
 */
export const CLOSURE_TIERS = {
  closed: { effects: ['closed'], minzoom: CLOSURE_MINZOOM, weight: 1, half: false },
  single: { effects: ['single-track'], minzoom: CLOSURE_MINZOOM, weight: 1, half: true },
  minor: { effects: ['diverted', 'slower', 'other'], minzoom: 10, weight: 0.48, half: false },
} as const;

/**
 * Closure width, which deliberately does not follow the route weight curve.
 *
 * Around 500 sections of the German network are closed outright on an ordinary
 * day and another 280 are down to one track - not a quirk of one reading, and
 * their median spell in effect is seven hours, so they cannot be filtered down
 * to a handful of "real" ones without lying about the rest. Drawn at the route
 * bands' weight, that many stripes at national zoom bury the network they are
 * annotating: the map stops being a rail map with construction on it and
 * becomes a construction map.
 *
 * So the stripe is thinner than a route band while the whole country is on
 * screen - enough to read where the work is concentrated, not enough to
 * compete - and grows past the bands only once the view is close enough for one
 * closure to be about one place.
 */
const CLOSURE_WIDTH_STOPS: [number, number][] = [
  [5, 1.2],
  [8, 2.4],
  [11, 5.0],
  [14, 8.0],
];

/**
 * How long the possession runs, as weight.
 *
 * This is the axis the overlay was missing. A weekend possession and a
 * four-month one are different facts about a line, and drawing them at one
 * width said they were the same thing. Weight is the encoding that survives the
 * zoom range the layer spans: at z6 the stripe is barely a pixel and a texture
 * or a colour ramp is unreadable, but "thicker than its neighbours" still
 * reads, and it reads as exactly what it means - more of the timetable, for
 * longer. On a reading of 22 August 2026 the day's feed split 874 / 813 / 887
 * across the three bands, so none of them is a rare case being made loud.
 *
 * The band is a tile property rather than something computed here because a
 * MapLibre expression cannot subtract two dates.
 *
 * The three weights are chosen against the tier weights so the two axes stay
 * readable together: the widest a minor restriction gets - months, at 0.48 x
 * 1.45 - is still narrower than the thinnest a closure gets, days at 1 x 0.7.
 * Without that, a four-month diversion would outweigh a weekend closure and the
 * stripe's thickness would mean two things at once. `style.test.ts` holds the
 * ranges apart.
 */
const BAND_WEIGHT: Record<ClosureBand, number> = {
  days: 0.7,
  weeks: 1,
  months: 1.45,
};

/**
 * The band factor at one zoom stop.
 *
 * It has to be built into each stop rather than multiplied over the finished
 * curve: MapLibre only accepts `zoom` as the input of a *top-level* `step` or
 * `interpolate`, so wrapping the interpolation in anything - even a multiply by
 * a constant - makes the whole expression invalid. A stop's *output* may depend
 * on the feature, which is the seam this uses.
 */
const bandStop = (px: number): ExpressionSpecification => [
  'match',
  ['get', 'band'],
  'days',
  px * BAND_WEIGHT.days,
  'months',
  px * BAND_WEIGHT.months,
  px * BAND_WEIGHT.weeks,
];

/**
 * The width curve at `scale` times its nominal weight, banded by duration.
 *
 * One function for the casing, the hazard and the offset that places a
 * half-width hazard, so all three stay locked to the same curve: an offset that
 * did not grow with the band would slide the stripe off the corridor it is
 * meant to sit inside as soon as the corridor got wider.
 */
const closureWidth = (scale: number): ExpressionSpecification =>
  [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...CLOSURE_WIDTH_STOPS.flatMap(([z, px]) => [z, bandStop(px * scale)]),
  ] as ExpressionSpecification;

export type ClosureTier = keyof typeof CLOSURE_TIERS;

/** Every closure layer, in draw order - for visibility toggling. */
export const CLOSURE_LAYER_IDS = (Object.keys(CLOSURE_TIERS) as ClosureTier[]).flatMap((tier) => [
  `closures-${tier}-casing`,
  `closures-${tier}-hazard`,
  `closures-${tier}-point`,
  `closures-${tier}-label`,
]);

/** Layers a click should hit-test - the visible marks, not the casings. */
export const CLOSURE_HIT_LAYER_IDS = (Object.keys(CLOSURE_TIERS) as ClosureTier[]).flatMap(
  (tier) => [`closures-${tier}-hazard`, `closures-${tier}-point`, `closures-${tier}-label`],
);

/**
 * The share of the corridor a single-track restriction's hazard covers, and how
 * far off centre it sits to do it.
 *
 * Half the width offset by a quarter of it would paint exactly one of two
 * tracks; the hazard is drawn a little narrower than that so a sliver of the
 * dark casing survives on both sides at the thin end of the zoom range, where a
 * flush edge would alias into a stripe that looks full width.
 */
const HALF_HAZARD = 0.42;
const HALF_OFFSET = 0.27;

const HAZARD_DARK = '#2b2b2b';

function closureLayers(): LayerSpecification[] {
  return (Object.keys(CLOSURE_TIERS) as ClosureTier[]).flatMap((tier) => {
    const { effects, minzoom, weight, half } = CLOSURE_TIERS[tier];
    const width = closureWidth(weight);
    // The hazard on a single-track restriction covers one side of the corridor
    // the casing draws; on the other two families it covers all of it.
    const hazardWidth = closureWidth(half ? weight * HALF_HAZARD : weight);
    const ofTier: ExpressionSpecification = ['in', ['get', 'effect'], ['literal', [...effects]]];
    // A circle layer draws one circle per *vertex*, so without this the marker
    // layer beads every routed closure along its own geometry - which reads as
    // a row of stations that are not there.
    const lines: ExpressionSpecification = ['all', ofTier, ['!=', ['geometry-type'], 'Point']];
    const points: ExpressionSpecification = ['all', ofTier, ['==', ['geometry-type'], 'Point']];

    return [
      {
        id: `closures-${tier}-casing`,
        type: 'line',
        source: 'rail',
        'source-layer': 'closures',
        minzoom,
        filter: lines,
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': HAZARD_DARK, 'line-width': width },
      },
      {
        // The stripes. `line-dasharray` is in multiples of the line width, so
        // the pattern keeps its proportions as the width grows with zoom
        // instead of turning into a solid line at one end of the range. A dash
        // longer than it is wide survives the thin end of that range, where a
        // square one aliases into a dotted grey.
        //
        // Where the tier is a single-track restriction this rides on one side
        // of the casing rather than down the middle of it, so half the corridor
        // stays dark: the mark says which part of the line is out, not merely
        // that some of it is.
        id: `closures-${tier}-hazard`,
        type: 'line',
        source: 'rail',
        'source-layer': 'closures',
        minzoom,
        filter: lines,
        layout: {
          'line-cap': 'butt',
          'line-join': half ? 'miter' : 'round',
          ...(half ? { 'line-miter-limit': 2 } : {}),
        },
        paint: {
          'line-color': LNVG.yellow,
          'line-width': hazardWidth,
          'line-dasharray': [1.6, 1.2],
          ...(half ? { 'line-offset': closureWidth(weight * HALF_OFFSET) } : {}),
        },
      },
      {
        id: `closures-${tier}-label`,
        type: 'symbol',
        source: 'rail',
        'source-layer': 'closures',
        minzoom: Math.max(8, minzoom),
        filter: lines,
        layout: {
          'symbol-placement': 'line-center',
          'text-font': FONT_BOLD,
          'text-size': 12,
          'text-padding': 7,
          'text-rotation-alignment': 'viewport',
          'text-offset': [0, -2.25],
          'text-field': [
            'concat',
            ['case', ['has', 'day'], ['concat', ['get', 'day'], '  '], 'Undated plan  '],
            [
              'match',
              ['get', 'effect'],
              'closed',
              t().closureEffect.closed,
              'single-track',
              t().closureEffect['single-track'],
              'slower',
              t().closureEffect.slower,
              'diverted',
              t().closureEffect.diverted,
              t().closureEffect.other,
            ],
            [
              'case',
              ['has', 'serviceCount'],
              [
                'concat',
                '  /  ',
                ['to-string', ['get', 'serviceCount']],
                ['case', ['==', ['get', 'serviceCount'], 1], ' shared line', ' shared lines'],
              ],
              '',
            ],
          ],
        },
        paint: { 'text-color': HAZARD_DARK, 'text-halo-color': '#fff4bc', 'text-halo-width': 2 },
      },
      {
        // 43% of a day's restrictions are inside one station and have no
        // extent to draw, so they get a mark rather than being left off. The
        // single-track marker is the same mark hollowed out - a ring with the
        // corridor showing through - because a circle has no side to take.
        id: `closures-${tier}-point`,
        type: 'circle',
        source: 'rail',
        'source-layer': 'closures',
        minzoom,
        filter: points,
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            bandStop(1.6),
            11,
            bandStop(3.4),
            14,
            bandStop(5.4),
          ] as ExpressionSpecification,
          'circle-color': half ? HAZARD_DARK : LNVG.yellow,
          'circle-stroke-color': half ? LNVG.yellow : HAZARD_DARK,
          'circle-stroke-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            0.8,
            14,
            2,
          ] as ExpressionSpecification,
        },
      },
    ];
  });
}

/**
 * OpenFreeMap vector basemap (OpenMapTiles schema), styled to sit quietly
 * under the LNVG route bands.
 *
 * Place, POI, and aerodrome labels are omitted so the basemap never duplicates
 * our own `city-labels` or station names. Railway tracks (main lines, sidings,
 * and urban rail) are kept and drawn beneath the coloured route bands so the
 * network stays grounded in real track geometry; muted street names appear at
 * z13.8+ in the self-hosted IBM Plex Sans font for tram and journey-planner context.
 */
const BASEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet';

function basemapLayers(): LayerSpecification[] {
  return [
    {
      id: 'basemap-landuse-residential',
      type: 'fill',
      source: 'basemap',
      'source-layer': 'landuse',
      filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood']]],
      paint: { 'fill-color': '#eaeae8' },
    },
    {
      id: 'basemap-landcover',
      type: 'fill',
      source: 'basemap',
      'source-layer': 'landcover',
      filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass', 'farmland']]],
      paint: { 'fill-color': '#e7ece5', 'fill-opacity': 0.55 },
    },
    {
      id: 'basemap-park',
      type: 'fill',
      source: 'basemap',
      'source-layer': 'park',
      paint: { 'fill-color': '#e2ebe0', 'fill-opacity': 0.65 },
    },
    {
      id: 'basemap-water',
      type: 'fill',
      source: 'basemap',
      'source-layer': 'water',
      paint: { 'fill-color': '#d5e3ed' },
    },
    {
      id: 'basemap-waterway',
      type: 'line',
      source: 'basemap',
      'source-layer': 'waterway',
      paint: { 'line-color': '#cde0ec', 'line-width': 1.2 },
    },
    {
      id: 'basemap-building',
      type: 'fill',
      source: 'basemap',
      'source-layer': 'building',
      minzoom: 13.5,
      paint: { 'fill-color': '#e3e3e0', 'fill-outline-color': '#d6d6d3' },
    },
    {
      id: 'basemap-roads-minor',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      minzoom: 12,
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track', 'path']]],
      paint: {
        'line-color': '#dcdcd8',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 2.6],
      },
    },
    {
      id: 'basemap-roads-major-casing',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary']]],
      paint: {
        'line-color': '#d2d2ce',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.0, 12, 3.0, 15, 6.5],
      },
    },
    {
      id: 'basemap-roads-major',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary']]],
      paint: {
        'line-color': LNVG.white,
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 12, 1.8, 15, 4.8],
      },
    },
    {
      id: 'basemap-roads-motorway',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk']]],
      paint: {
        'line-color': '#c8c8c4',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.9, 10, 2.0, 14, 4.2],
      },
    },
    {
      id: 'basemap-boundaries',
      type: 'line',
      source: 'basemap',
      'source-layer': 'boundary',
      filter: ['all', ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': '#c7c7c4',
        'line-width': ['case', ['==', ['get', 'admin_level'], 2], 1.4, 0.8],
        'line-dasharray': [4, 2],
      },
    },
    {
      id: 'basemap-rail-service',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      minzoom: 13,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['has', 'service']],
      paint: {
        'line-color': '#b0b4ba',
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.7, 16, 1.4],
      },
    },
    {
      id: 'basemap-rail-transit',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'transit'],
      paint: {
        'line-color': '#aeb3ba',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 15, 1.4],
        'line-dasharray': [2, 2],
        'line-opacity': ['case', ['==', ['get', 'brunnel'], 'tunnel'], 0.4, 0.85],
      },
    },
    {
      id: 'basemap-rail-main-base',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]],
      paint: {
        'line-color': BASEMAP_RAIL_MAIN_COLOR,
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.8, 11, 1.4, 14, 2.4, 16, 3.0],
        'line-opacity': ['case', ['==', ['get', 'brunnel'], 'tunnel'], 0.4, 0.9],
      },
    },
    {
      id: 'basemap-rail-main-dash',
      type: 'line',
      source: 'basemap',
      'source-layer': 'transportation',
      minzoom: 11,
      filter: [
        'all',
        ['==', ['get', 'class'], 'rail'],
        ['!', ['has', 'service']],
        ['!=', ['get', 'brunnel'], 'tunnel'],
      ],
      paint: {
        'line-color': LNVG.ground,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 14, 1.4, 16, 1.8],
        'line-dasharray': [3, 3],
      },
    },
    {
      id: 'basemap-street-names',
      type: 'symbol',
      source: 'basemap',
      'source-layer': 'transportation_name',
      minzoom: 13.8,
      filter: [
        'all',
        ['!=', ['get', 'class'], 'rail'],
        ['!=', ['get', 'class'], 'transit'],
        ['!=', ['get', 'brunnel'], 'tunnel'],
      ],
      layout: {
        'symbol-placement': 'line',
        'text-field': ['get', 'name'],
        'text-font': FONT_REGULAR,
        'text-size': 10.5,
      },
      paint: {
        'text-color': '#787878',
        'text-halo-color': LNVG.ground,
        'text-halo-width': 1.2,
      },
    },
  ];
}

/** Geographic anchors at regional scale; station names take over on zooming in. */
export const cityLabelFilter = cityVisible(['get', 'population'], ['==', ['get', 'place'], 'city']);

/** Default basemap main-rail colour (Explore); softened to neutral grey in Plan mode. */
export const BASEMAP_RAIL_MAIN_COLOR = '#949aa3';
export const PLAN_BASEMAP_RAIL_MAIN_COLOR = '#adb3bb';
/** Default city-label paint (Explore); muted in Plan mode so journey stops lead. */
export const CITY_LABEL_TEXT_COLOR = INK;
export const CITY_LABEL_HALO_COLOR = LNVG.white;
export const CITY_LABEL_OPACITY: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  11,
  1,
  12,
  0,
];
export const PLAN_CITY_LABEL_TEXT_COLOR = '#6b6b6b';
export const PLAN_CITY_LABEL_HALO_COLOR = 'rgba(255, 255, 255, 0.72)';
export const PLAN_CITY_LABEL_OPACITY: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  11,
  0.42,
  12,
  0,
];

function cityLayer(): SymbolLayerSpecification {
  return {
    id: 'city-labels',
    type: 'symbol',
    source: 'places',
    minzoom: 5,
    maxzoom: 12,
    filter: cityLabelFilter,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': FONT_BOLD,
      'text-size': ['interpolate', ['linear'], ['zoom'], 5, 13, 8, 16, 11, 17],
      'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
      'text-radial-offset': 0.7,
      'text-justify': 'auto',
      'text-padding': 12,
      'symbol-sort-key': ['-', 0, ['get', 'population']],
    },
    paint: {
      'text-color': CITY_LABEL_TEXT_COLOR,
      'text-halo-color': CITY_LABEL_HALO_COLOR,
      'text-halo-width': 2,
      'text-opacity': CITY_LABEL_OPACITY,
    },
  };
}

export interface StyleOptions {
  /** Base path the site is served from, e.g. "/OpenRailTransitmap/". */
  base: string;
  /**
   * Whether the pointer can hover. A touch screen cannot, and the hover layers
   * are a set of geometry in every tile that it would never see drawn.
   */
  hover?: boolean;
}

export function buildStyle({ base, hover = true }: StyleOptions): StyleSpecification {
  const style: StyleSpecification = {
    version: 8,
    name: 'Everyline Maps',
    glyphs: `${base}fonts/{fontstack}/{range}.pbf`,
    sources: {
      // Features are identified by their line, so hovering can light a line
      // through feature-state instead of rebuilding tiles.
      rail: {
        type: 'vector',
        url: `pmtiles://${base}tiles/rail.pmtiles`,
        promoteId: { routes: 'line' },
      },
      bus: {
        type: 'vector',
        tiles: [`pmtiles://${base}tiles/bus.pmtiles/{z}/{x}/{y}`],
        minzoom: 10,
        maxzoom: 13,
        promoteId: { routes: 'line' },
      },
      'smooth-tapers': {
        type: 'geojson',
        promoteId: 'line',
        data: { type: 'FeatureCollection', features: [] },
      },
      basemap: { type: 'vector', url: BASEMAP_TILEJSON },
      places: { type: 'geojson', data: `${base}places.geojson` },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': LNVG.ground } },
      ...basemapLayers(),
    ],
  };

  // Placement runs from the top down: cities anchor regional views, and station
  // names outrank repeated line badges. Station marks always allow overlap.
  // Badges paint over construction hazards: a hazard stripe crossing a badge
  // otherwise leaves just a sliver of its halo in the route colour, which reads
  // as a stray line fragment.
  style.layers.push(
    ...routeLayers(hover),
    ...closureLayers(),
    busBadgeLayer(),
    badgeLayer(),
    collapsedBadgeLayer(),
    ...stationLayers(),
    cityLayer(),
  );
  return style;
}

/** Layer ids that carry per-line features, for filtering and feature-state. */
export const ROUTE_LAYER_IDS = [
  ...MODES.map((m) => `route-${m}`),
  ...MODES.map((m) => `route-${m}-casing`),
  ...MODES.filter(hasExpandedCopy).flatMap((m) => [
    `route-${m}${LD_EXPANDED_SUFFIX}`,
    `route-${m}${LD_EXPANDED_SUFFIX}-casing`,
    `taper-${m}${LD_EXPANDED_SUFFIX}`,
    `taper-${m}${LD_EXPANDED_SUFFIX}-casing`,
  ]),
  ...MODES.map((m) => `taper-${m}`),
  ...MODES.map((m) => `taper-${m}-casing`),
  'bus-route-badges',
  'route-badges',
  'ld-count-badges',
];

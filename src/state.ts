/**
 * URL-encoded view state, so any view is linkable and survives a reload.
 *
 *   #10.45/51.16/6.2        map position (lon/lat/zoom)
 *   ?line=regional|gvh|re1  selected line
 *   ?modes=longdistance,regional  visible transport modes (empty: none)
 *   ?op=DB Regio~erixx      only these operators (empty: none of them)
 *   ?opoff=DB Regio         every operator except these
 *   ?closures=0             construction overlay off
 *   ?disruptions=0          live disruptions off
 *   ?show=timetable         the selected line's timetable rather than its punctuality
 *   ?day=2026-12-19         which day of it; absent meaning today
 *   ?ui=map|peek|expanded   sidebar hidden / folded / reading size
 *   ?tab=plan|explore       journey planner or line index (explore by default unless from/to is set)
 *   ?from= / ?to=           the planner's two ends (see `encodePlace`)
 *   ?at= / ?arrive=1        depart-at / arrive-by, absent meaning "leave now"
 *   ?travel=bike            planner view, absent meaning transit
 *   ?pmodes=rail,bus        which modes the planner may use
 *   ?fare=ticket            regional-only / Deutschland-Ticket-only routing
 *   ?bike=30&carry=1        minutes in the saddle at each end, bike carriage
 *   ?journey=               selected journey's query time, page and leg identity
 */

import {
  isDefaultBikeRouteOptions,
  readBikeRouteUrlParams,
  writeBikeRouteUrlParams,
} from '../shared/bike-routing.ts';
import { MODES, type Mode } from '../shared/lnvg.ts';
import { operatorShown, readOperators, writeOperators, type OperatorFilter } from './operators.ts';
import { MODE_GROUPS, readTravelMode, type Place } from './routing.ts';
import { isDay } from './timetable.ts';
import {
  BIKE_STEPS,
  defaultPlannerState,
  type PlannerState,
  type SharedJourney,
} from './planner.ts';

function readSharedJourney(q: URLSearchParams): PlannerState['sharedJourney'] {
  const encoded = q.get('journey');
  if (encoded === null) return q.has('itin') ? 'legacy' : null;
  try {
    const value: unknown = JSON.parse(encoded);
    const [iso, cursor, identity] = Array.isArray(value) ? (value as unknown[]) : [];
    if (typeof iso === 'string' && typeof cursor === 'string' && typeof identity === 'string') {
      const time = new Date(iso);
      if (Number.isFinite(time.getTime()) && identity) {
        return { time, cursor: cursor || undefined, identity } satisfies SharedJourney;
      }
    }
  } catch {
    // A broken link must never select a result by position.
  }
  return 'legacy';
}

/**
 * How much of the chrome is showing, on a phone and off it.
 *
 * `full` is the working sheet, `peek` folds both content bodies away to the
 * shared handle and summary, `expanded` gives the sheet the screen for reading
 * long evidence, and `hidden` drops the chrome entirely for map-only viewing.
 * Only `peek` and `expanded` change anything in the narrow layout, where the
 * sheet exists; `hidden` applies at every width.
 */
export type ChromeMode = 'full' | 'peek' | 'expanded' | 'hidden';

/** Which half of the sidebar is showing. The map underneath is the same either way. */
export type Tab = 'explore' | 'plan';

/** Which evidence about a line the inspector is showing. */
export type Evidence = 'punctuality' | 'timetable';

export interface ViewState {
  center: [number, number];
  zoom: number;
  selected: string | null;
  /** Kept across selections, so lines can be compared one after another. */
  evidence: Evidence;
  /** The timetable's day as `YYYY-MM-DD`, or null for today, whenever that is read. */
  day: string | null;
  modes: Set<Mode>;
  operators: OperatorFilter;
  closures: boolean;
  disruptions: boolean;
  chrome: ChromeMode;
  tab: Tab;
  plan: PlannerState;
}

type SelectableLine = { mode: Mode; operator: string };

/**
 * Drop a selected line that the loaded registry or active filters do not draw.
 * Returns whether the state changed so a restored URL can be rewritten.
 */
export function normalizeSelection(
  state: ViewState,
  lines: ReadonlyMap<string, SelectableLine>,
): boolean {
  if (!state.selected) return false;
  const line = lines.get(state.selected);
  if (line && state.modes.has(line.mode) && operatorShown(state.operators, line.operator)) {
    return false;
  }
  state.selected = null;
  return true;
}

/**
 * A place as one URL parameter: `stopId~lat~lon~name`.
 *
 * The name is carried so a restored link can fill the field in without a
 * geocode round trip, and the coordinates so a place that is not a stop - an
 * address, a park, a pin dropped on the map - survives at all. `~` is the
 * separator because it is the one ASCII punctuation mark German station names
 * do not use; any that turns up anyway is replaced rather than escaped, since
 * losing a tilde from a label costs nothing and a broken parse costs the link.
 */
export function encodePlace(p: Place): string {
  const clean = p.name.replace(/~/g, '-');
  return `${p.stopId ?? ''}~${p.lat.toFixed(5)}~${p.lon.toFixed(5)}~${clean}`;
}

export function decodePlace(raw: string | null): Place | null {
  if (!raw) return null;
  const [stopId, lat, lon, ...rest] = raw.split('~');
  // Empty before numeric, for the same reason the bike parameter is read that
  // way below: `Number('')` is 0, and 0/0 is a real coordinate in the Gulf of
  // Guinea, so a truncated link would silently plan a journey from there.
  if (!lat || !lon) return null;
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    name: rest.join('~') || `${latitude}, ${longitude}`,
    lat: latitude,
    lon: longitude,
    stopId: stopId || null,
    area: '',
    kind: stopId ? 'STOP' : 'PLACE',
  };
}

export function readState(fallback: { center: [number, number]; zoom: number }): ViewState {
  const q = new URLSearchParams(location.search);

  let center = fallback.center;
  let zoom = fallback.zoom;
  const hash = location.hash.replace(/^#/, '');
  if (hash) {
    const [z, lat, lon] = hash.split('/').map(Number);
    if ([z, lat, lon].every(Number.isFinite)) {
      zoom = z;
      center = [lon, lat];
    }
  }

  const modesParam = q.get('modes');
  const modes =
    modesParam !== null
      ? new Set(
          modesParam.split(',').filter((m): m is Mode => (MODES as readonly string[]).includes(m)),
        )
      : new Set<Mode>(MODES);

  const plan = defaultPlannerState();
  plan.from = decodePlace(q.get('from'));
  plan.to = decodePlace(q.get('to'));
  const at = q.get('at');
  const when = at ? new Date(at) : null;
  plan.time = when && !Number.isNaN(when.getTime()) ? when : null;
  plan.arriveBy = q.get('arrive') === '1';
  const pmodes = q.get('pmodes');
  if (pmodes) {
    const keys = new Set(MODE_GROUPS.map((g) => g.key));
    const chosen = pmodes.split(',').filter((k) => keys.has(k));
    if (chosen.length) plan.groups = new Set(chosen);
  }
  // An unknown value stays `any` rather than being coaxed into a preset -
  // a link that quietly drops ICE legs is worse than one that ignores a typo.
  plan.fare =
    q.get('fare') === 'ticket' ? 'ticket' : q.get('fare') === 'regional' ? 'regional' : 'any';
  // Read the raw string first, and only then convert. `Number(null)` is 0, and
  // parsing before checking for absence would obscure whether the link asked
  // for `bike=0` or omitted it.
  const bikeParam = q.get('bike');
  if (bikeParam !== null) {
    const bike = Number(bikeParam);
    // Snapped to a step rather than accepted verbatim: the slider has no
    // position for 37 minutes, and a value it cannot show is a control that lies.
    if (bikeParam.trim() && Number.isFinite(bike)) {
      plan.bikeMinutes = BIKE_STEPS.reduce((best, step) =>
        Math.abs(step - bike) < Math.abs(best - bike) ? step : best,
      );
    }
  }
  plan.carriage = plan.bikeMinutes > 0 && q.get('carry') === '1';
  plan.travelMode = readTravelMode(q.get('travel')) ?? plan.travelMode;
  plan.bikeRoute = readBikeRouteUrlParams(q);
  plan.sharedJourney = readSharedJourney(q);

  const tabParam = q.get('tab');
  const hasTrip = Boolean(plan.from || plan.to);
  const tab: Tab =
    tabParam === 'plan'
      ? 'plan'
      : tabParam === 'explore'
        ? 'explore'
        : hasTrip
          ? 'plan'
          : 'explore';

  return {
    center,
    zoom,
    selected: q.get('line'),
    evidence: q.get('show') === 'timetable' ? 'timetable' : 'punctuality',
    day: isDay(q.get('day')) ? q.get('day') : null,
    modes: modes.size || modesParam === '' ? modes : new Set<Mode>(MODES),
    operators: readOperators(q),
    closures: q.get('closures') !== '0',
    disruptions: q.get('disruptions') !== '0',
    chrome:
      q.get('ui') === 'map'
        ? 'hidden'
        : q.get('ui') === 'peek'
          ? 'peek'
          : q.get('ui') === 'expanded'
            ? 'expanded'
            : 'full',
    tab,
    plan,
  };
}

/** Replace (never push) so panning does not fill the browser history. */
export function writeState(s: ViewState) {
  const q = new URLSearchParams();
  if (s.selected) {
    q.set('line', s.selected);
    if (s.evidence === 'timetable') {
      q.set('show', 'timetable');
      if (s.day) q.set('day', s.day);
    }
  }
  if (s.modes.size !== MODES.length) q.set('modes', [...s.modes].join(','));
  writeOperators(q, s.operators);
  if (!s.closures) q.set('closures', '0');
  if (!s.disruptions) q.set('disruptions', '0');
  if (s.chrome === 'hidden') q.set('ui', 'map');
  if (s.chrome === 'peek') q.set('ui', 'peek');
  if (s.chrome === 'expanded') q.set('ui', 'expanded');

  const p = s.plan;
  const hasTrip = Boolean(p.from || p.to);
  if (s.tab === 'plan' && !hasTrip) q.set('tab', 'plan');
  else if (s.tab === 'explore' && hasTrip) q.set('tab', 'explore');
  if (p.from) q.set('from', encodePlace(p.from));
  if (p.to) q.set('to', encodePlace(p.to));
  if (p.time) q.set('at', p.time.toISOString());
  if (p.arriveBy) q.set('arrive', '1');
  if (p.travelMode !== 'transit') q.set('travel', p.travelMode);
  if (p.fare !== 'any') q.set('fare', p.fare);
  if (p.groups.size !== MODE_GROUPS.length) q.set('pmodes', [...p.groups].join(','));
  // Only when it differs from the default, so an untouched planner adds nothing
  // to a link that is mostly about the map.
  if (p.bikeMinutes !== defaultPlannerState().bikeMinutes) q.set('bike', String(p.bikeMinutes));
  if (p.bikeMinutes > 0 && p.carriage) q.set('carry', '1');
  if (
    p.travelMode === 'bike' ||
    p.travelMode === 'compare' ||
    !isDefaultBikeRouteOptions(p.bikeRoute)
  ) {
    writeBikeRouteUrlParams(q, p.bikeRoute);
  }
  if (p.sharedJourney === 'legacy') q.set('itin', '');
  else if (p.sharedJourney) {
    const { time, cursor, identity } = p.sharedJourney;
    q.set('journey', JSON.stringify([time.toISOString(), cursor ?? '', identity]));
  }

  const hash = `#${s.zoom.toFixed(2)}/${s.center[1].toFixed(4)}/${s.center[0].toFixed(4)}`;
  const query = q.size ? `?${q}` : '';
  history.replaceState(null, '', `${location.pathname}${query}${hash}`);
}

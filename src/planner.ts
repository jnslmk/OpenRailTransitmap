import {
  bookingQuoteEndpoint,
  BOOKING_QUOTE_WINDOW,
  freshBookingPrice,
  type BookingPrice,
} from './booking-quotes.ts';
import { bookingRailLegs } from './booking-alternatives.ts';
import {
  compareBookingPrices,
  fareLeads,
  splitPrices,
  type BookingComparison,
} from './booking-comparison.ts';
import { findBookingSplits } from './booking-splits.ts';
import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  normalizeBikeRouteOptions,
  type BikeRouteOptions,
} from '../shared/bike-routing.ts';
import { isBikeRoutingEnabled } from './bike-routing.ts';
import {
  bikeStyleSummaryText,
  renderBikeRouteSummaryDetail,
  renderBikeStyleControls,
} from './planner-bike-controls.ts';
import { el } from './dom.ts';
import { berlinDate, berlinInstant, formatClock, noticeInstant } from './timetable.ts';
/**
 * The Plan panel: two places, a time, some chips, a bike slider, and a list of
 * ways to get there.
 *
 * ## Why it is a tab and not a page
 *
 * Google Maps' planner takes over the screen. Here the network *is* the
 * product - the whole map exists to show what runs where - so planning happens
 * in the sidebar the map already has, with the map continuous underneath and
 * never replaced. On a narrow screen that sidebar is already a bottom sheet
 * that folds to its handle, which is the phone pattern this borrows, and the
 * planner inherits it for nothing.
 *
 * ## Where the bike sits
 *
 * Not in a corner. A transit planner is a solved problem and this map does not
 * need to solve it again; what it can do that the big ones will not is take
 * seriously that a rider will cycle for an hour to reach a better train. So the
 * ride-distance slider is a first-class control with a plain-language label,
 * and the two things the data cannot honestly support - a bike-carriage
 * guarantee, and a "no bikes" claim - are refused rather than faked. See the
 * note on `bikesAllowed` in routing.ts.
 *
 * ## Load
 *
 * `plan()` runs for deliberate searches and for the tightest change of the
 * one journey the rider opens.
 * Never on a pan, never on a keystroke, never for a journey merely listed.
 * The open journey is brought up to date without searching: see `refreshOpen`.
 * The geocoder is debounced here, because only this module knows what a keystroke is.
 */

import { noteTexts, t } from './strings.ts';
import { icon } from './icons.ts';
import {
  boardingDetails,
  isBikeRestrictionNote,
  isGermanStop,
  type BoardingDetails,
} from './boarding.ts';
import {
  BIKE_MODES,
  bookingLink,
  dbBookingSearch,
  geocode,
  isDeutschlandTicketEligible,
  itineraryTravelMode,
  journeyIdentity,
  placeFromLonLat,
  plan,
  reverseGeocode,
  MODE_GROUPS,
  FARE_MODES,
  ALL_TRANSIT_MODES,
  TRAVEL_MODES,
  type Place,
  type PlanResult,
  type Itinerary,
  type Leg,
  type LegPlace,
  type TransitMode,
  type FareFilter,
  type TravelMode,
} from './routing.ts';
import type { Disruption, DisruptionFeed } from '../shared/disruptions.ts';
import { applyLive } from './db-live.ts';
import {
  currentEstimate,
  estimateDelays,
  estimateLater,
  learnedUntil,
  type DelayEstimate,
} from './delay-estimate.ts';
import { departureUnconfirmed } from './live.ts';
import { disruptionCause, formatWallClock, readDisruptions, readingAge } from './disruptions.ts';
import { disruptionsOnLeg, effectsOn } from './journey-disruptions.ts';
import { platformMoved } from './iris.ts';
import {
  clearRecents,
  formatRecentDay,
  loadRecentPlaces,
  loadRecentTrips,
  recordRecentPlace,
  recordRecentTrip,
  type RecentTrip,
} from './recents.ts';
import { loadSavedStart, saveStartingPoint } from './planner-storage.ts';
import {
  journeyView,
  resolvePlaceName,
  stationKey,
  transferPlatforms,
  type JourneyLeg,
  type Interchange,
  type JourneyFocus,
} from './itinerary.ts';
import {
  applySavedJourney,
  buildSavedJourney,
  isJourneySaved,
  loadSavedJourneys,
  removeSavedJourney,
  savedJourneyId,
  saveSavedJourneys,
  upsertSavedJourney,
  type SavedJourney,
} from './saved-journeys.ts';
import {
  formatFareAmount,
  loadBahnCard,
  resolveItineraryFare,
  saveBahnCard,
  type BahnCard,
  type FareDisplay,
} from './fares.ts';
import { formatMinutes, type PunctualityFile } from './punctuality.ts';
import {
  assessItineraryReliability,
  forecastTransferMargin,
  scoresMissing,
  type JourneyReliability,
  type LegReliability,
  type TransferReliability,
} from './journey-reliability.ts';
import {
  changeMinutes,
  dayLabel,
  daysAfter,
  earliestAfterMissed,
  tightestChange,
  retimed,
  shorterThanWalk,
  nextAfterMissed,
  rowVerdict,
  type RowVerdict,
  legBar,
} from './journey-compare.ts';
import {
  changeRoom,
  changesState,
  journeyProblems,
  plannedChangeMinutes,
  platformExpected,
  stopTiming,
  journeyTiming,
  offToday,
  type JourneyTiming,
  type StopTiming,
  walkMinutes,
  type JourneyProblem,
} from './journey-status.ts';
import { isRetryablePlanFailure, planFailure } from './plan-failure.ts';
import { journeyNow, type JourneyNow } from './journey-now.ts';
import {
  canRefresh,
  fetchTripStops,
  isCurrent,
  LIVE_BEHIND,
  refreshJourney,
  RETRY_AFTER,
  staleAfter,
  type TripStop,
  type TripStops,
} from './journey-live.ts';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * The stops on the ride slider, in minutes.
 *
 * Not a continuous range: the difference that matters is between "the station
 * near me" and "any station in the county", and it is four or five steps wide,
 * not sixty. Measured in docs/spike-transitous.md, an hour's budget reaches
 * 1,321 stops against 88 at half an hour, and the returned legs plateau at 52
 * minutes - so 90 is the last step that buys anything.
 */
export const BIKE_STEPS = [0, 10, 15, 20, 30, 45, 60, 90];

export interface SharedJourney {
  time: Date;
  cursor?: string;
  identity: string;
}

export interface PlannerState {
  from: Place | null;
  to: Place | null;
  /** null means "leave now", which is re-evaluated at each search. */
  time: Date | null;
  arriveBy: boolean;
  /** Keys from `MODE_GROUPS`. */
  groups: Set<string>;
  /** Fare preset; anything other than `any` overrides the chips entirely. */
  fare: FareFilter;
  travelMode: TravelMode;
  bikeMinutes: number;
  carriage: boolean;
  bikeRoute: BikeRouteOptions;
  /** Index into the current result. Local to this page of this response. */
  selected: number | null;
  sharedJourney: SharedJourney | 'legacy' | null;
}

export function defaultPlannerState(): PlannerState {
  return {
    from: null,
    to: null,
    time: null,
    arriveBy: false,
    groups: new Set(MODE_GROUPS.map((g) => g.key)),
    fare: 'any',
    travelMode: 'transit',
    bikeMinutes: 0,
    carriage: false,
    bikeRoute: { ...DEFAULT_BIKE_ROUTE_OPTIONS },
    selected: null,
    sharedJourney: null,
  };
}

export interface AlternativeItinerary {
  itinerary: Itinerary;
  index: number;
}

export interface PlannerHost {
  state: PlannerState;
  /** Show on the map the journey whose row is being pointed at, or none. */
  onHover: (itinerary: Itinerary | null) => void;
  /** Draw this itinerary on the map (with optional alternative routes), or clear it. */
  onItinerary: (itinerary: Itinerary | null, alternatives?: AlternativeItinerary[]) => void;
  /** The journey on the map has new times: relabel it, but leave the view alone. */
  onItineraryTimes: (itinerary: Itinerary) => void;
  /** Highlight a leg, or zoom to a numbered interchange. Not part of URL state. */
  onFocus: (focus: JourneyFocus) => void;
  /** Write the planner's state back into the URL. */
  persist: () => void;
  /** A search answered with these journeys: credit the source, score them. */
  onRoutingUsed: (itineraries: Itinerary[]) => void;
  /** Deutsche Bahn's live data is on show: credit the source. */
  onDbLiveUsed: () => void;
  /** Our delay estimates are on show: credit the record they learned from. */
  onEstimatesUsed: () => void;
  /** Disruptions from DB InfraGO's register are on show: credit the source. */
  onDisruptionsUsed: () => void;
  /** The journeys on show have other times now: say them again on the map. */
  onRetimed: () => void;
  /** Let the rider tap a point on the map to fill this endpoint. */
  onPickOnMap?: (which: 'from' | 'to') => void;
}

let host: PlannerHost;
let result: PlanResult | null = null;
/** The disruptions on the network, and whether the latest try to read them failed. */
let disruptions: { feed: DisruptionFeed; failed: boolean } | null = null;
let resultCursor: string | undefined;
let replayTime: Date | undefined;
let retryCursor: string | undefined;
let retryRestore = false;
let sharedUnavailable = false;
let refreshedJourneyUnavailable = false;
let status: 'idle' | 'loading' | 'error' | 'empty' = 'idle';
let statusDetail = '';
let statusRetry = true;
let inFlight: AbortController | null = null;
let focusedPart: JourneyFocus = null;
let bahnCard: BahnCard = 'none';
let optionsOpen = false;
let bikeOpen = false;
let bikeStyleOpen = false;
let bikeCustomizeOpen = false;
let formCollapsed = false;

function buildBikeStylePanel(compact: boolean): HTMLElement {
  return renderBikeStyleControls({
    options: host.state.bikeRoute,
    compact,
    disclosureOpen: bikeStyleOpen,
    onToggleDisclosure: (open) => {
      bikeStyleOpen = open;
    },
    customizeOpen: bikeCustomizeOpen,
    onToggleCustomize: (open) => {
      bikeCustomizeOpen = open;
    },
    onChange: (next) => {
      host.state.bikeRoute = next;
      host.persist();
      if (fieldPlace('from') && host.state.to) {
        runPlan(undefined, { collapse: formCollapsed });
      } else {
        redraw();
      }
    },
  });
}
let savedStart: Place | null = null;
let savedJourneys: SavedJourney[] = [];
/** null = auto (open when no search results are on screen, folded when results show). */
let savedOpen: boolean | null = null;
let punctualityData: PunctualityFile | null = null;
/** Whether the scores of the journeys on show are still on their way. */
let punctualityPending = false;
/**
 * The journey whose details are open. Apart from `selected`, which is the one
 * drawn on the map: a fresh search draws its first journey but leaves every row
 * closed, so they can be compared.
 */
let expanded: number | null = null;

type TripView = {
  index: number;
  opener: string;
  scrollTop: number;
  previousFocus: JourneyFocus;
  openDetails: boolean[];
  request: AbortController | null;
  stops: Map<number, TripStops | null>;
};
let tripView: TripView | null = null;

function clearTripView(): void {
  tripView?.request?.abort();
  tripView = null;
}

type Missed = {
  /** The earliest departure it was asked for; other times make it another question. */
  after: number;
} & (
  | { status: 'loading'; ac: AbortController }
  | { status: 'done'; next: Itinerary | null }
  | { status: 'error'; message: string }
);
/** What happens if a change is missed, per journey and change, once asked for. */
const missed = new Map<string, Missed>();

/** Runs whose answer may still change, also after a first one is on show. */
const asking = new Set<AbortController>();
let missedPreview: { key: string; after: number; ac: AbortController; update: () => void } | null =
  null;

function forgetMissed(): void {
  for (const ac of asking) ac.abort();
  asking.clear();
  missedPreview = null;
  missed.clear();
}

/** When a journey brought up to date on its own got its times; else its list's. */
const updatedAt = new WeakMap<Itinerary, Date>();
/** One at a time, whoever asked: see `refreshOpen`. */
let refreshing: { itinerary: Itinerary; ac: AbortController; at: number } | null = null;
/** The longest a refresh may take. */
const REFRESH_LIMIT = 20_000;
/** The last attempt that failed, for the note beside the age and the pause after it. */
let failedRefresh: { itinerary: Itinerary; at: number } | null = null;
/** Folds the reader opened, kept over a redraw they did not ask for. */
const openFolds = new Set<string>();

/** A phone, where the finished form is in the way of the answer. */
export const PHONE = '(max-width: 820px) and (pointer: coarse)';
const onPhone = () => window.matchMedia(PHONE).matches;

/**
 * What is currently in each place field, including text the rider has typed but
 * not chosen from the suggestions.
 *
 * `redraw` rebuilds the form, and a field that fell back to the committed place
 * would silently eat whatever was being typed in it - most visibly when one end
 * is seeded from a station on the map while the other is half-written. The
 * committed `Place` is the fallback, not the source of truth for the field.
 */
const fieldText: Record<'from' | 'to', string | null> = { from: null, to: null };

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function clockAt(date: Date, tz: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: tz ?? undefined,
  }).format(date);
}

/** `1h42` / `47 min` - a duration a rider compares at a glance, not a precise one. */
export function formatDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Compact duration for narrow travel-mode buttons so multi-hour trips stay single-line. */
function formatCompactDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/**
 * `<input type="date">` and `<input type="time">` want wall-clock in the fixed
 * shapes `2026-08-25` and `07:12`. It is German wall-clock, as results are. That
 * is the *value* only: what the rider sees in the field is formatted by the
 * browser, in their own locale - see the note on `plan-at` in `buildForm`.
 */
const toDateInput = (date: Date) => berlinDate(date.getTime());
const toTimeInput = (date: Date) => formatClock(date.getTime());

/**
 * A chosen time the clock change skips. It stays in the fields, with `was`, the
 * time chosen before, so that nothing is searched until it is put right.
 */
let skipped: { day: string; clock: string; was: Date | null } | null = null;
const skippedTime = () => (skipped && skipped.was === host.state.time ? skipped : null);

/** Why a request failed and what to do about it. */
const failureText = (err: unknown) => t().planFailure(planFailure(err, navigator.onLine));

/** Stops whatever was asked for: its answer is for a time no longer wanted. */
function dropSearch(): void {
  clearTripView();
  cancelLookup();
  inFlight?.abort();
  refreshing?.ac.abort();
  refreshing = null;
  failedRefresh = null;
  forgetMissed();
  result = null;
  host.state.selected = null;
  expanded = null;
  formCollapsed = false;
  sharedUnavailable = false;
  refreshedJourneyUnavailable = false;
  host.state.sharedJourney = null;
  host.persist();
  status = 'idle';
  showSelected();
}

/** Clears what `dropSearch` dropped from the screen, leaving the form and its focus alone. */
function paintNoResults(): void {
  mount?.querySelector('.plan-jump')?.remove();
  const old = mount?.querySelector('.plan-results');
  if (!old) return;
  const empty = buildResults();
  empty.id = old.id;
  old.replaceWith(empty);
}

function bikeGlyph(): SVGSVGElement {
  return icon('bike');
}
function walkGlyph(): SVGSVGElement {
  return icon('walk');
}

const platformText = (track: string, place: { trackUsual?: boolean }) =>
  place.trackUsual ? t().platformUsual(track) : t().planPlatform(track);

const isBike = (leg: Leg) => BIKE_MODES.has(leg.mode);

const matchesMode = (mode: TravelMode, itinerary: Itinerary) =>
  mode === 'compare' || itineraryTravelMode(itinerary) === mode;

function firstModeResult(mode: TravelMode, itineraries: Itinerary[]): number | null {
  const index = itineraries.findIndex((itinerary) => matchesMode(mode, itinerary));
  return index < 0 ? null : index;
}

function rememberTrip(state: PlannerState): void {
  if (!state.from || !state.to) return;
  recordRecentTrip({
    from: state.from,
    to: state.to,
    bikeMinutes: state.bikeMinutes,
    carriage: state.carriage,
    travelMode: state.travelMode,
    bikeRoute: state.bikeRoute,
  });
}

function needsRequeryForMode(
  previousMode: TravelMode,
  nextMode: TravelMode,
  currentResult: PlanResult | null,
): boolean {
  if (!isBikeRoutingEnabled()) return false;
  if (!currentResult) return false;
  const hasBRouterBike = currentResult.itineraries.some(
    (it) => it.direct && it.legs.some((leg) => Boolean(leg.bikeSummary)),
  );
  const hadBikeAttempt = hasBRouterBike || currentResult.bikeError !== undefined;
  // Switching from bike-only (no Transitous call) to any transit/walk/compare mode needs Transitous.
  if (previousMode === 'bike' && nextMode !== 'bike') return true;
  // Switching into bike or compare without a BRouter result/attempt needs BRouter.
  if ((nextMode === 'bike' || nextMode === 'compare') && !hadBikeAttempt) return true;
  return false;
}

function selectTravelMode(mode: TravelMode): void {
  const state = host.state;
  if (state.travelMode === mode) return;
  const previousMode = state.travelMode;
  state.travelMode = mode;
  if (
    state.from &&
    state.to &&
    (status === 'error' || needsRequeryForMode(previousMode, mode, result))
  ) {
    state.selected = expanded = null;
    host.persist();
    runPlan(undefined, { collapse: formCollapsed });
    return;
  }
  const current = state.selected === null ? null : result?.itineraries[state.selected];
  if (status === 'idle' && result) {
    if (!current || !matchesMode(mode, current)) {
      state.selected = firstModeResult(mode, result.itineraries);
      expanded = null;
    }
    if (mode === 'bike' || mode === 'walk') expanded = state.selected;
    syncSharedJourney();
    showSelected();
    if (state.selected !== null) rememberTrip(state);
  } else if (!current || !matchesMode(mode, current)) {
    state.selected = expanded = null;
    syncSharedJourney();
    showSelected();
  }
  host.persist();
  redraw();
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

function query(collapse = false): void {
  const s = host.state;
  if (!fieldPlace('from') || !s.to) {
    status = 'error';
    statusDetail = t().planNeedBoth;
    statusRetry = true;
    redraw();
    return;
  }

  runPlan(undefined, { collapse });
}

// Keep the prefill local until a search or explicit selection commits it to the trip.
function fieldPlace(which: 'from' | 'to'): Place | null {
  return host.state[which] ?? (which === 'from' && fieldText.from === null ? savedStart : null);
}

/** What a place field shows: typed text, or else the committed place. */
const fieldValue = (which: 'from' | 'to') =>
  (fieldText[which] ?? fieldPlace(which)?.name ?? '').trim();

/** Whether a field holds a place, or enough text to look one up. */
function canResolve(which: 'from' | 'to'): boolean {
  const value = fieldValue(which);
  return value.length >= 2 || (!!value && value === fieldPlace(which)?.name.trim());
}

/** A field holds text that is not the name of its committed place. */
const isTyped = (which: 'from' | 'to') =>
  fieldValue(which) !== (fieldPlace(which)?.name.trim() ?? '');

const readyToPlan = () =>
  !!fieldPlace('from') && !!host.state.to && !isTyped('from') && !isTyped('to');

/**
 * The lookup of typed names, kept apart from `inFlight`: a search already
 * running is only replaced once there are two places to replace it with.
 */
let lookup: AbortController | null = null;
/** Held here so that a redraw during the lookup keeps the message. */
let lookupNote = '';

function cancelLookup(): void {
  lookup?.abort();
  lookup = null;
  lookupNote = '';
}

function paintSubmit(form: ParentNode | null | undefined): void {
  const button = form?.querySelector<HTMLButtonElement>('.plan-submit');
  const note = form?.querySelector<HTMLElement>('.plan-submit-note');
  if (!button || !note) return;
  button.disabled = !!lookup || !!skippedTime() || !canResolve('from') || !canResolve('to');
  button.classList.toggle('is-dirty', isTyped('from') || isTyped('to') || !result);
  // After a failed search "Try again" stands in, but it would repeat the old places.
  button.hidden = status === 'error' && !isTyped('from') && !isTyped('to');
  note.textContent = lookupNote;
  note.hidden = !lookupNote;
}

const paintForm = () => paintSubmit(mount?.querySelector('.plan-form'));

/**
 * The Find routes button. A name typed but never picked from the suggestions is
 * taken as the geocoder's best hit, as Enter does in the field.
 */
async function submitForm(): Promise<void> {
  const typed = (['from', 'to'] as const)
    .filter(isTyped)
    .map((which) => ({ which, text: fieldText[which], place: host.state[which] }));
  if (!typed.length) {
    query(true);
    return;
  }

  cancelLookup();
  const ac = new AbortController();
  lookup = ac;
  lookupNote = t().planSearching;
  paintForm();

  let found: (Place | undefined)[] = [];
  let failure = '';
  try {
    found = await Promise.all(
      typed.map(async ({ which }) => (await geocode(fieldValue(which), ac.signal))[0]),
    );
  } catch (err) {
    failure = failureText(err);
  }
  if (ac.signal.aborted) return;
  lookup = null;
  // The rider may have swapped the ends, or picked a place, while this was out.
  const stale = typed.some((f) => fieldText[f.which] !== f.text || host.state[f.which] !== f.place);
  lookupNote = stale ? '' : failure || (found.some((place) => !place) ? t().planNoPlaces : '');
  if (stale || lookupNote) {
    paintForm();
    return;
  }
  typed.forEach(({ which }, i) => {
    const place = found[i]!;
    host.state[which] = place;
    fieldText[which] = place.name;
    recordRecentPlace(place);
  });
  host.persist();
  query(true);
}

function runPlan(
  pageCursor: string | undefined,
  {
    restore = false,
    refresh = false,
    collapse = false,
  }: { restore?: boolean; refresh?: boolean; collapse?: boolean } = {},
): void {
  const s = host.state;
  const from = fieldPlace('from');
  if (!from || !s.to) return;
  if (skippedTime()) {
    dropSearch();
    redraw();
    return;
  }
  s.from = from;
  const shared = restore ? s.sharedJourney : null;
  const saved = shared && shared !== 'legacy' ? shared : null;
  const previous =
    refresh && !restore && s.selected !== null ? result?.itineraries[s.selected] : undefined;
  const wasOpen = previous !== undefined && expanded === s.selected;
  const requestedMode = s.travelMode;
  const cursor = saved?.cursor ?? pageCursor;
  replayTime = saved?.time;
  sharedUnavailable = false;
  refreshedJourneyUnavailable = false;
  if (!restore && !previous) {
    s.sharedJourney = null;
    host.persist();
  }

  cancelLookup();
  inFlight?.abort();
  refreshing?.ac.abort();
  refreshing = null;
  failedRefresh = null;
  clearTripView();
  openFolds.clear();
  const ac = new AbortController();
  inFlight = ac;
  status = 'loading';
  forgetMissed();
  redraw();

  const modes = chosenModes();

  plan(
    {
      from,
      to: s.to,
      time: saved?.time ?? s.time ?? new Date(),
      exactTime: Boolean(saved || s.time),
      arriveBy: s.arriveBy,
      modes,
      bike: { maxRideSeconds: s.bikeMinutes * 60, carriage: s.carriage },
      travelMode: s.travelMode,
      bikeRoute: s.bikeRoute,
      pageCursor: cursor,
    },
    ac.signal,
    refresh,
  )
    .then((r) => {
      if (ac.signal.aborted) return;
      // Earlier/Later replace the list rather than growing it: an unbounded list
      // of near-identical departures is not what the buttons are for, and the
      // cursors come back fresh on each page so paging stays possible.
      result = r;
      resultCursor = cursor;
      status = r.itineraries.length ? 'idle' : 'empty';
      const keepPrevious = previous && matchesMode(s.travelMode, previous);
      const restoreSelection =
        shared && s.sharedJourney === shared && s.travelMode === requestedMode;
      const identity =
        (restoreSelection && saved?.identity) || (keepPrevious && journeyIdentity(previous));
      const match = identity
        ? r.itineraries.findIndex((itinerary) => journeyIdentity(itinerary) === identity)
        : -1;
      const matched = r.itineraries[match];
      // Old links can name a whole-trip street route without a travel-mode parameter.
      if (restoreSelection && matched && !matchesMode(s.travelMode, matched))
        s.travelMode = itineraryTravelMode(matched);
      sharedUnavailable = !!restoreSelection && match < 0;
      s.selected =
        restoreSelection || keepPrevious
          ? match < 0
            ? null
            : match
          : cursor === undefined || s.travelMode === 'bike' || s.travelMode === 'walk'
            ? firstModeResult(s.travelMode, r.itineraries)
            : null;
      expanded =
        restoreSelection ||
        (keepPrevious && wasOpen) ||
        s.travelMode === 'bike' ||
        s.travelMode === 'walk'
          ? s.selected
          : null;
      // Keep an unavailable link intact across reloads while offering fresh results.
      if (!sharedUnavailable) syncSharedJourney();
      refreshedJourneyUnavailable = !!keepPrevious && match < 0;
      if (r.itineraries.length) {
        if (!restore && firstModeResult(s.travelMode, r.itineraries) !== null) rememberTrip(s);
        if (
          collapse &&
          // A lookup still out, or its message, needs the form to be seen.
          !lookup &&
          !lookupNote &&
          !mount?.querySelector(
            '.plan-form input:focus, .plan-form select:focus, .plan-options button:focus',
          )
        )
          formCollapsed = true;
        punctualityPending = true;
        host.onRoutingUsed(r.itineraries);
      }
      showSelected();
      host.persist();
      redraw();
      showDisruptions();
      // Afterwards, so that a slow second source never holds up the journeys.
      const live = applyLive(r.itineraries);
      void live
        .then(() => (ac.signal.aborted ? false : estimateDelays(r.itineraries, 'ends')))
        .then((found) => {
          if (found && !ac.signal.aborted) showEstimates();
        });
      void live.then((changed) => {
        // Not `result !== r`: an update of the open journey also makes a new list.
        if (!changed || ac.signal.aborted) return;
        host.onDbLiveUsed();
        host.onRetimed();
        const shown =
          host.state.selected === null ? null : result?.itineraries[host.state.selected];
        if (shown) host.onItineraryTimes(shown);
        keepingPlace(redrawInPlace);
      });
    })
    .catch((err) => {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (!previous || !matchesMode(s.travelMode, previous)) {
        result = null;
        host.state.selected = null;
        expanded = null;
        showSelected();
      }
      status = 'error';
      // The planner says what went wrong and what to do next, as far as a rider
      // would act differently; see `plan-failure.ts`. The departure board keeps
      // its one quiet note.
      retryCursor = cursor;
      retryRestore = restore;
      const failure = planFailure(err, navigator.onLine);
      statusDetail = failureText(err);
      // Asking again for a day without a timetable, >150 km bike trip, or uncovered area cannot help.
      const noTimetable = failure.kind === 'out-of-range';
      statusRetry = isRetryablePlanFailure(failure);
      // A saved "leave now" journey shows no date to change: offer today instead.
      if (noTimetable && restore && host.state.time === null) {
        statusDetail = t().planSavedExpired;
        statusRetry = true;
        retryCursor = undefined;
        retryRestore = false;
      }
      redraw();
    });
}

/**
 * The services to route on. A fare preset answers the whole question on its own,
 * so the chips stand down rather than half-apply - they cannot express "rail,
 * but no ICE" in the first place, which is the very restriction asked for.
 */
function chosenModes(): Set<TransitMode> {
  const s = host.state;
  const modes = new Set<TransitMode>(
    s.fare !== 'any'
      ? FARE_MODES[s.fare]
      : MODE_GROUPS.filter((g) => s.groups.has(g.key)).flatMap((g) => g.modes),
  );
  if (!modes.size) ALL_TRANSIT_MODES.forEach((m) => modes.add(m));
  return modes;
}

const onLeg = (leg: Leg): Disruption[] =>
  disruptions && leg.transit ? disruptionsOnLeg(leg, disruptions.feed.disruptions) : [];

/** Ask what is disrupted on the way. Journeys without a train there ask nobody. */
function showDisruptions(): void {
  const trains = (of: PlanResult | null) =>
    of?.itineraries.flatMap((it) => it.legs.filter((leg) => leg.transit)) ?? [];
  if (!trains(result).length) return;
  readDisruptions()
    .then(
      (feed) => ({ feed, failed: false }),
      // What was read before is still the best there is, with its age.
      () => disruptions && { ...disruptions, failed: true },
    )
    .then((next) => {
      if (!next || (next.feed === disruptions?.feed && next.failed === disruptions.failed)) return;
      const before = trains(result).some((leg) => onLeg(leg).length);
      disruptions = next;
      const after = trains(result).some((leg) => onLeg(leg).length);
      if (after) host.onDisruptionsUsed();
      if (status === 'idle' && (before || after)) keepingPlace(redrawInPlace);
    })
    .catch((err: unknown) => console.error('[planner] disruptions failed unexpectedly:', err));
}

/** A disruption on the way of a leg: what and where in a line, the rest unfolded. */
function disruptionFold(leg: Leg, d: Disruption, key: string): HTMLElement {
  const s = t();
  const fold = el('details', `leg-disruption${d.severe ? ' is-severe' : ''}`);
  keepFold(fold, key);
  const summary = el('summary', '');
  summary.dataset.keep = key;
  const chevron = icon('chevron-down', 16);
  chevron.classList.add('plan-disclosure-chevron');
  const what = el('span', '');
  what.append(el('strong', '', s.planDisruption(disruptionCause(d))), ` ${d.section}`);
  summary.append(icon('alert-triangle', 16), what, chevron);
  const body = el('div', 'leg-disruption-body');
  const effects = [...new Set(effectsOn(d, leg.mode))].map((e) => s.disruptions.effect[e]);
  body.append(el('p', '', effects.join(', ')));
  const lasts = [
    ...(d.begin ? [`${s.disruptions.since} ${formatWallClock(d.begin)}`] : []),
    ...(d.end ? [`${s.disruptions.until.toLowerCase()} ${formatWallClock(d.end)}`] : []),
  ];
  if (lasts.length) body.append(el('p', '', lasts.join(', ')));
  const message = [d.subcause, d.text].filter(Boolean).join('\n');
  if (message) {
    const text = el('p', 'disruption-text', message);
    text.lang = 'de';
    body.append(el('p', 'leg-sub', s.disruptions.message), text);
  }
  const age = disruptions
    ? `${readingAge(disruptions.feed, disruptions.failed)} (DB InfraGO). `
    : '';
  body.append(el('p', 'leg-sub', age + s.planDisruptionCaveat));
  fold.append(summary, body);
  return fold;
}

function syncSharedJourney(): void {
  const index = host.state.selected;
  const itinerary = index === null ? null : result?.itineraries[index];
  host.state.sharedJourney =
    result && itinerary
      ? { time: result.queryTime, cursor: resultCursor, identity: journeyIdentity(itinerary) }
      : null;
  sharedUnavailable = false;
  refreshedJourneyUnavailable = false;
}

function showSelected(): void {
  clearTripView();
  focusedPart = null;
  const i = host.state.selected;
  const selected = i !== null ? (result?.itineraries[i] ?? null) : null;
  const alternatives: AlternativeItinerary[] =
    selected && result
      ? result.itineraries
          .map((itinerary, index) => ({ itinerary, index }))
          .filter(
            ({ index, itinerary }) => index !== i && matchesMode(host.state.travelMode, itinerary),
          )
          .slice(0, 3)
      : [];
  host.onItinerary(selected, alternatives);
}

// ---------------------------------------------------------------------------
// The place fields
// ---------------------------------------------------------------------------

/**
 * One origin/destination field with its own suggestion list.
 *
 * Debounced at 350 ms and cancelled on every fresh keystroke, so typing a place
 * name costs one geocode rather than one per letter - the cheapest of the two
 * things this module owes Transitous.
 */
function placeField(
  which: 'from' | 'to',
  listHost: HTMLElement,
  closeOther: () => void,
): { box: HTMLElement; input: HTMLInputElement; close: () => void } {
  const s = t();
  const state = host.state;
  const current = fieldPlace(which);

  const box = el('div', 'plan-field');
  const input = el('input', 'search');
  input.type = 'text';
  input.name = which;
  input.placeholder = which === 'from' ? s.planFrom : s.planTo;
  input.setAttribute('aria-label', which === 'from' ? s.planFrom : s.planTo);
  input.value = fieldText[which] ?? current?.name ?? '';
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', `plan-${which}-suggestions`);

  const list = el('div', 'plan-suggestions');
  list.id = `plan-${which}-suggestions`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', input.placeholder);
  box.append(input);
  listHost.append(list);

  let timer: number | undefined;
  let ac: AbortController | null = null;
  let options: { row: HTMLElement; run: () => void }[] = [];
  let active = -1;
  /** An Enter that arrived before the geocoder answered, to honour when it does. */
  let takeFirst = false;

  const close = () => {
    window.clearTimeout(timer);
    ac?.abort();
    ac = null;
    takeFirst = false;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    list.innerHTML = '';
    list.classList.remove('open', 'is-quick');
    options = [];
  };

  const activate = (index: number) => {
    active = index;
    for (let i = 0; i < options.length; i++) {
      const { row } = options[i];
      row.classList.toggle('is-active', i === active);
      row.setAttribute('aria-selected', String(i === active));
    }
    const currentOpt = options[active];
    if (currentOpt) {
      input.setAttribute('aria-activedescendant', currentOpt.row.id);
      currentOpt.row.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  function choose(place: Place) {
    if (which === 'from') state.from = place;
    else state.to = place;
    fieldText[which] = place.name;
    input.value = place.name;
    recordRecentPlace(place);
    close();
    host.persist();
    const complete = readyToPlan();
    // On a phone the answer is what the second place was for: the keyboard goes
    // and the form folds. With a keyboard the field keeps focus, so typing on
    // needs no second trip to it.
    const fold = complete && onPhone();
    if (fold) input.blur();
    else input.focus({ preventScroll: true });
    // Both ends known is the moment a search is worth making unasked; it is
    // the one place this module plans without an explicit submit, and it
    // matches what a rider means by filling in the second box.
    if (complete) query(fold);
    else redraw();
  }

  function repeatTrip(trip: RecentTrip) {
    state.from = trip.from;
    state.to = trip.to;
    state.travelMode = trip.travelMode ?? 'transit';
    state.bikeMinutes = trip.bikeMinutes;
    state.carriage = trip.carriage;
    state.bikeRoute = trip.bikeRoute
      ? normalizeBikeRouteOptions(trip.bikeRoute)
      : { ...DEFAULT_BIKE_ROUTE_OPTIONS };
    fieldText.from = trip.from.name;
    fieldText.to = trip.to.name;
    recordRecentPlace(trip.from);
    recordRecentPlace(trip.to);
    close();
    host.persist();
    const fold = onPhone();
    if (fold) input.blur();
    query(fold);
  }

  function useCurrentLocation(statusEl: HTMLElement) {
    if (!navigator.geolocation) {
      statusEl.textContent = s.locateError;
      statusEl.hidden = false;
      return;
    }
    ac?.abort();
    const controller = new AbortController();
    ac = controller;
    statusEl.textContent = s.planLocating;
    statusEl.hidden = false;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (controller.signal.aborted || !input.isConnected) return;
        const { longitude: lon, latitude: lat } = pos.coords;
        reverseGeocode(lon, lat, controller.signal)
          .then((place) => {
            if (controller.signal.aborted || !input.isConnected) return;
            ac = null;
            choose(place ?? placeFromLonLat(lon, lat, s.planCurrentLocation));
          })
          .catch(() => {
            if (controller.signal.aborted || !input.isConnected) return;
            ac = null;
            choose(placeFromLonLat(lon, lat, s.planCurrentLocation));
          });
      },
      (err) => {
        if (controller.signal.aborted || !input.isConnected) return;
        ac = null;
        statusEl.textContent = err.code === 1 ? s.locateDenied : s.locateError;
        statusEl.hidden = false;
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }

  function showQuickOptions(): void {
    if (!input.isConnected) return;
    closeOther();
    ac?.abort();
    ac = null;
    window.clearTimeout(timer);
    options = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'true');
    list.classList.add('open', 'is-quick');
    list.innerHTML = '';

    const keepFocus = (e: MouseEvent) => e.preventDefault();
    const locStatus = el('p', 'muted plan-quick-status');
    locStatus.setAttribute('role', 'status');
    locStatus.hidden = true;

    const addQuickAction = (
      idSuffix: string,
      iconName: 'current-location' | 'map-pin' | 'bookmark',
      label: string,
      run: () => void,
    ) => {
      const btn = el('button', 'plan-suggestion plan-quick-action');
      btn.type = 'button';
      btn.id = `plan-${which}-quick-${idSuffix}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.tabIndex = -1;
      btn.onmousedown = keepFocus;
      btn.append(icon(iconName, 18), el('span', 'plan-quick-label', label));
      btn.onclick = run;
      list.appendChild(btn);
      options.push({ row: btn, run });
    };

    const start = savedStart;
    if (which === 'from' && start) {
      addQuickAction('saved-start', 'bookmark', s.planUseSavedStart(start.name), () =>
        choose(start),
      );
    }
    addQuickAction('location', 'current-location', s.planCurrentLocation, () =>
      useCurrentLocation(locStatus),
    );
    if (host.onPickOnMap) {
      addQuickAction('map', 'map-pin', s.planUseMap, () => {
        close();
        host.onPickOnMap?.(which);
      });
    }
    list.appendChild(locStatus);

    const trips = loadRecentTrips();
    const places = loadRecentPlaces();
    let clearAdded = false;
    const makeHeader = (headingText: string) => {
      const head = el('div', 'plan-quick-head');
      head.appendChild(el('span', 'plan-quick-heading', headingText));
      if (!clearAdded && (trips.length || places.length)) {
        clearAdded = true;
        const clearBtn = el('button', 'plan-quick-clear', s.planClearRecents);
        clearBtn.type = 'button';
        clearBtn.id = `plan-${which}-quick-clear`;
        clearBtn.setAttribute('role', 'option');
        clearBtn.setAttribute('aria-selected', 'false');
        clearBtn.tabIndex = -1;
        clearBtn.setAttribute('aria-label', s.planClearRecentsLabel);
        clearBtn.onmousedown = keepFocus;
        const runClear = () => {
          clearRecents();
          showQuickOptions();
        };
        clearBtn.onclick = runClear;
        head.appendChild(clearBtn);
        options.push({ row: clearBtn, run: runClear });
      }
      return head;
    };

    if (trips.length) {
      list.appendChild(makeHeader(s.planRecentTrips));
      for (const [index, trip] of trips.entries()) {
        const row = el('div', 'plan-recent-trip');
        const btn = el('button', 'plan-suggestion plan-recent-trip-main');
        btn.type = 'button';
        btn.id = `plan-${which}-trip-${index}`;
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', 'false');
        btn.tabIndex = -1;
        btn.onmousedown = keepFocus;
        btn.appendChild(el('span', 'plan-suggestion-name', `${trip.from.name} → ${trip.to.name}`));
        const day = formatRecentDay(trip.at, { today: s.planToday, yesterday: s.planYesterday });
        const mode = trip.travelMode ? s.planTravelModes[trip.travelMode] : '';
        const bike =
          trip.bikeMinutes > 0 && trip.travelMode !== 'bike' && trip.travelMode !== 'walk'
            ? s.planBikeSummary(trip.bikeMinutes)
            : '';
        const meta = [day, mode, bike].filter(Boolean).join(', ');
        btn.appendChild(el('span', 'plan-suggestion-area', meta));
        const run = () => repeatTrip(trip);
        btn.onclick = run;

        const repeat = el('button', 'plan-repeat-btn', s.planRepeat);
        repeat.type = 'button';
        repeat.tabIndex = -1;
        repeat.setAttribute('aria-label', `${s.planRepeat} ${trip.from.name} → ${trip.to.name}`);
        repeat.onmousedown = keepFocus;
        repeat.onclick = run;

        row.append(btn, repeat);
        list.appendChild(row);
        options.push({ row: btn, run });
      }
    }

    if (places.length) {
      list.appendChild(makeHeader(s.planRecentPlaces));
      for (const [index, entry] of places.entries()) {
        const p = entry.place;
        const btn = el('button', 'plan-suggestion');
        btn.type = 'button';
        btn.id = `plan-${which}-recent-${index}`;
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', 'false');
        btn.tabIndex = -1;
        btn.onmousedown = keepFocus;
        btn.append(el('span', 'plan-suggestion-name', p.name));
        if (p.area) btn.append(el('span', 'plan-suggestion-area', p.area));
        if (p.kind === 'STOP') btn.classList.add('is-stop');
        const run = () => choose(p);
        btn.onclick = run;
        list.appendChild(btn);
        options.push({ row: btn, run });
      }
    }
  }

  function search(text: string): void {
    if (!input.isConnected) return;
    closeOther();
    ac?.abort();
    ac = new AbortController();
    const signal = ac.signal;
    options = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'true');
    list.classList.remove('is-quick');
    list.classList.add('open');
    list.innerHTML = '';
    list.appendChild(el('p', 'muted', s.planSearching));
    geocode(text, signal)
      .then((places) => {
        if (signal.aborted || !input.isConnected) return;
        ac = null;
        list.innerHTML = '';
        if (!places.length) {
          takeFirst = false;
          list.appendChild(el('p', 'muted', s.planNoPlaces));
          return;
        }
        options = [];
        for (const [index, p] of places.entries()) {
          const row = el('button', 'plan-suggestion');
          row.type = 'button';
          row.id = `plan-${which}-option-${index}`;
          row.setAttribute('role', 'option');
          row.tabIndex = -1;
          row.onmousedown = (e) => e.preventDefault();
          row.append(el('span', 'plan-suggestion-name', p.name));
          if (p.area) row.append(el('span', 'plan-suggestion-area', p.area));
          if (p.kind === 'STOP') row.classList.add('is-stop');
          const run = () => choose(p);
          row.onclick = run;
          list.appendChild(row);
          options.push({ row, run });
        }
        activate(0);
        if (takeFirst) {
          takeFirst = false;
          choose(places[0]);
        }
      })
      .catch((err) => {
        if (signal.aborted || !input.isConnected) return;
        ac = null;
        takeFirst = false;
        list.innerHTML = '';
        list.appendChild(el('p', 'muted', failureText(err)));
      });
  }

  input.onfocus = () => {
    if (!input.value.trim()) showQuickOptions();
  };

  input.onclick = () => {
    if (!input.value.trim() && !list.classList.contains('open')) showQuickOptions();
  };

  input.oninput = () => {
    close();
    const text = input.value;
    fieldText[which] = text;
    cancelLookup();
    paintSubmit(input.closest('.plan-form'));
    if (!text.trim()) {
      showQuickOptions();
      return;
    }
    if (text.trim().length < 2) return;
    timer = window.setTimeout(() => search(text), 350);
  };

  /**
   * Enter takes the highlighted suggestion, initially the geocoder's best hit.
   *
   * If nothing is on offer yet the request has not been made or not come back:
   * rather than swallow the key, the debounce is skipped, the search goes out
   * at once, and the choice is made when it lands. So Enter never does nothing.
   */
  input.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (
      e.key === 'ArrowDown' &&
      !options.length &&
      !input.value.trim() &&
      !list.classList.contains('open')
    ) {
      e.preventDefault();
      showQuickOptions();
      if (options.length) activate(0);
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
      e.preventDefault();
      const next =
        active < 0
          ? e.key === 'ArrowDown'
            ? 0
            : options.length - 1
          : (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      activate(next);
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (options.length && active >= 0) {
      options[active].run();
      return;
    }
    if (input.value.trim().length < 2) return;
    window.clearTimeout(timer);
    takeFirst = true;
    if (!ac) search(input.value);
  };

  // A blur that lands on a suggestion must not close the list before the click.
  input.onblur = () =>
    window.setTimeout(() => {
      if (document.activeElement !== input) close();
    }, 150);
  return { box, input, close };
}

// ---------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------

function syncTravelDurations(picker: HTMLElement): void {
  for (const mode of TRAVEL_MODES) {
    const label = picker.querySelector<HTMLElement>(`[data-travel-duration="${mode}"]`);
    if (!label) continue;
    const index = status === 'idle' && result ? firstModeResult(mode, result.itineraries) : null;
    const itinerary = index === null ? null : result?.itineraries[index];
    const duration =
      itinerary && !journeyTiming(itinerary)?.broken
        ? formatCompactDuration(itinerary.seconds)
        : '';
    label.textContent = duration;
    label.hidden = !duration;
  }
}

function buildTravelModes(): HTMLElement {
  const s = t();
  const picker = el('div', 'plan-travel-modes');
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', s.planTravelMode);
  const glyphs = { transit: 'train', bike: 'bike', walk: 'walk', compare: 'layout-grid' } as const;
  for (const mode of TRAVEL_MODES) {
    const button = el('button', 'plan-travel-mode');
    button.type = 'button';
    button.dataset.keep = `travel:${mode}`;
    button.title = s.planTravelModes[mode];
    button.setAttribute('aria-pressed', String(mode === host.state.travelMode));
    button.append(
      icon(glyphs[mode], 18),
      el('span', 'plan-travel-label sr-only', s.planTravelModes[mode]),
    );
    if (mode !== 'compare') {
      const duration = el('span', 'plan-travel-duration');
      duration.dataset.travelDuration = mode;
      button.append(document.createTextNode(' '), duration);
    }
    button.onclick = () => selectTravelMode(mode);
    picker.append(button);
  }
  syncTravelDurations(picker);
  return picker;
}

function buildStartingPoint(input: HTMLInputElement, close: () => void) {
  const s = t();
  const button = el('button', 'plan-start');
  button.type = 'button';
  button.dataset.keep = 'saved-start';
  const note = el('p', 'muted plan-start-note');
  note.setAttribute('role', 'status');
  note.hidden = true;

  const selected = () => (isTyped('from') ? null : fieldPlace('from'));
  const isSaved = (place: Place, saved: Place) =>
    place.stopId && saved.stopId
      ? place.stopId === saved.stopId
      : place.lat.toFixed(5) === saved.lat.toFixed(5) &&
        place.lon.toFixed(5) === saved.lon.toFixed(5);

  function paint() {
    const place = selected();
    button.hidden = !place;
    if (!place) return;
    const saved = savedStart && isSaved(place, savedStart);
    const label = saved
      ? s.planRemoveSavedStart(place.name)
      : savedStart
        ? s.planReplaceStart
        : s.planSaveStart;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.classList.toggle('is-saved', !!saved);
    button.replaceChildren(icon(saved ? 'bookmark-filled' : 'bookmark', 16));
  }

  button.onclick = () => {
    const place = selected();
    if (!place) return;
    const next = savedStart && isSaved(place, savedStart) ? null : place;
    if (!saveStartingPoint(next)) {
      note.hidden = false;
      note.textContent = s.planSaveStartFailed;
      return;
    }
    note.hidden = true;
    savedStart = next;
    paint();
    if (button.hidden) {
      close();
      input.value = '';
      paintSubmit(button.closest('.plan-form'));
      input.focus({ preventScroll: true });
    }
    say(next ? s.planStartSaved : s.planStartRemoved);
  };

  paint();
  return { button, note, paint };
}

function buildForm(): HTMLElement {
  const s = t();
  const state = host.state;
  const box = el('div', 'panel plan-form');

  // --- where ---------------------------------------------------------------
  const places = el('div', 'plan-places');
  const suggestionsHost = el('div', 'plan-suggestions-host');
  let closeFrom = () => {};
  let closeTo = () => {};
  const fromField = placeField('from', suggestionsHost, () => closeTo());
  const toField = placeField('to', suggestionsHost, () => closeFrom());
  const startingPoint = buildStartingPoint(fromField.input, fromField.close);
  fromField.box.append(startingPoint.button);
  fromField.input.addEventListener('input', startingPoint.paint);
  closeFrom = fromField.close;
  closeTo = toField.close;
  places.append(fromField.box, toField.box);

  const swap = el('button', 'plan-swap');
  swap.type = 'button';
  swap.title = s.planSwap;
  swap.setAttribute('aria-label', s.planSwap);
  swap.appendChild(icon('arrows-up-down'));
  swap.onclick = () => {
    [state.from, state.to] = [state.to, fieldPlace('from')];
    [fieldText.from, fieldText.to] = [fieldText.to ?? (state.from ? null : ''), fieldText.from];
    host.persist();
    if (readyToPlan()) query();
    else redraw();
  };
  places.appendChild(swap);
  box.append(places, suggestionsHost, startingPoint.note, buildTravelModes());

  // --- when ----------------------------------------------------------------
  const when = el('div', 'plan-when');
  const whenHead = el('div', 'plan-when-head');
  const toggle = el('div', 'plan-toggle');
  toggle.setAttribute('role', 'group');
  toggle.setAttribute('aria-label', s.planTimeMode);
  const modeButton = (key: 'depart' | 'arrive', text: string, name: string) => {
    const button = el('button', '', text);
    button.type = 'button';
    button.dataset.when = key;
    button.setAttribute('aria-label', name);
    button.onclick = () => {
      const arriveBy = key === 'arrive';
      if (state.arriveBy === arriveBy) return;
      state.arriveBy = arriveBy;
      // Arriving needs a time to arrive by; leaving can simply be now.
      if (arriveBy || state.time) state.time = picked() ?? state.time ?? new Date();
      if (skipped) skipped.was = state.time;
      paintWhen();
      if (skippedTime()) {
        refuse();
        return;
      }
      host.persist();
      if (state.from && state.to) query();
      else repaint();
    };
    return button;
  };
  const depart = modeButton('depart', s.planDepartShort, s.planDepartAt);
  const arrive = modeButton('arrive', s.planArriveShort, s.planArriveBy);
  toggle.append(depart, arrive);
  whenHead.appendChild(toggle);

  /**
   * A day and a clock, as two native fields rather than one `datetime-local`.
   *
   * Two reasons. A combined field has to fit a date *and* a clock in one
   * control, and in a sidebar this narrow the browser drops the clock off the
   * end - which leaves a planner that cannot be asked for the 07:12.
   *
   * And the fields are told the rider's own locale rather than inheriting the
   * page's. This interface is English and the document says so, but the day a
   * German rider writes 25.08.2026 is not a day to offer them as 08/25/2026 -
   * and Firefox formats a date field by the document's language, not the
   * browser's. Where the browser's own locale already governs (Chrome, Safari)
   * `lang` says the same thing, so all three end up formatting for the rider.
   *
   * Until a time is chosen the pair reads "Today" and "Now", which is what a
   * search without one asks for.
   */
  const at = el('div', 'plan-at');
  const day = el('input', 'select plan-date');
  day.type = 'date';
  day.lang = navigator.language;
  day.setAttribute('aria-label', s.planDate);
  day.dataset.when = 'date';

  const clock = el('input', 'select plan-time');
  clock.type = 'time';
  clock.lang = navigator.language;
  clock.setAttribute('aria-label', s.planTime);
  clock.dataset.when = 'time';

  const seed = state.time ?? new Date();

  const preset = (field: HTMLInputElement, text: string, name: string) => {
    const button = el('button', 'select plan-preset', text);
    button.type = 'button';
    button.dataset.when = `preset-${field.type}`;
    button.setAttribute('aria-label', `${name}: ${text}`);
    // Opens the field on the present moment, which is then what is searched.
    button.onclick = () => {
      state.time = new Date();
      paintWhen();
      host.persist();
      field.focus();
      if (state.from && state.to) query();
      else repaint();
    };
    return button;
  };

  const reset = el('button', 'plan-now', s.planTimeNow);
  reset.type = 'button';
  reset.dataset.when = 'now';
  reset.title = s.planLeaveNow;
  reset.setAttribute('aria-label', s.planLeaveNow);
  reset.onclick = () => {
    skipped = null;
    state.time = null;
    state.arriveBy = false;
    paintWhen();
    // The button just pressed is gone; the keyboard stays with the time.
    depart.focus();
    host.persist();
    if (state.from && state.to) query();
    else repaint();
  };

  function paintWhen(): void {
    depart.setAttribute('aria-pressed', String(!state.arriveBy));
    arrive.setAttribute('aria-pressed', String(state.arriveBy));
    const now = state.time === null;
    at.classList.toggle('is-now', now);
    if (now) {
      at.replaceChildren(
        preset(day, s.planToday, s.planDate),
        preset(clock, s.planTimeNow, s.planTime),
      );
      return;
    }
    const draft = skippedTime();
    day.value = draft?.day ?? toDateInput(state.time!);
    clock.value = draft?.clock ?? toTimeInput(state.time!);
    at.replaceChildren(day, clock, reset);
  }
  paintWhen();

  // What the fields cannot say: whose clock they read, and where it changes.
  const timeNote = el('p', 'plan-time-note');
  timeNote.setAttribute('role', 'status');
  const paintTimeNote = (): void => {
    const draft = skippedTime();
    timeNote.classList.toggle('is-bad', !!draft);
    timeNote.textContent = '';
    const chosenAt = state.time && berlinInstant(toDateInput(state.time), toTimeInput(state.time));
    if (draft) {
      timeNote.textContent = s.planTimeSkipped(draft.clock, draft.day);
    } else if (state.time && chosenAt?.kind === 'repeated') {
      timeNote.textContent = s.planTimeRepeated(
        toTimeInput(state.time),
        toDateInput(state.time),
        state.time >= chosenAt.second,
      );
    } else if (state.time && state.time.getTimezoneOffset() !== berlinOffset(state.time)) {
      timeNote.textContent = s.planTimeGerman;
    }
    timeNote.hidden = state.time === null || !timeNote.textContent;
  };
  paintTimeNote();

  /**
   * The two fields read as one instant: null while either is empty, or when the
   * clocks skip it, which is noted. Of a time shown twice, the first is taken
   * unless the second is what is already chosen.
   */
  const picked = (): Date | null => {
    skipped = null;
    if (!day.value || !clock.value) return null;
    // A year still being typed, or one digit too many, is not a day yet.
    if (!/^\d{4}-/.test(day.value) || day.value < '1900') return null;
    const held = state.time ?? seed;
    if (toDateInput(held) === day.value && toTimeInput(held) === clock.value) return held;
    const read = berlinInstant(day.value, clock.value);
    if (read.kind !== 'skipped') return read.kind === 'ok' ? read.at : read.first;
    skipped = { day: day.value, clock: clock.value, was: state.time };
    return null;
  };

  const refuse = () => {
    dropSearch();
    paintNoResults();
    paintTimeNote();
    paintForm();
  };
  /** Without both ends there is no search to redraw for. */
  const repaint = () => {
    paintTimeNote();
    paintForm();
  };

  // Half a time is not a time. An emptied field is put back to what was already
  // chosen rather than searched with, so the pair always says something true.
  const chosen = () => {
    const instant = picked();
    if (skipped) {
      refuse();
      return;
    }
    if (!instant) {
      const fallback = state.time ?? new Date();
      if (!day.value) day.value = toDateInput(fallback);
      if (!clock.value) clock.value = toTimeInput(fallback);
      return;
    }
    state.time = instant;
    host.persist();
    if (state.from && state.to) query();
    else repaint();
  };
  day.onchange = chosen;
  clock.onchange = chosen;

  when.append(whenHead, at, timeNote);
  box.appendChild(when);

  // --- options & bike disclosures ------------------------------------------
  const disclosures = el('div', 'plan-disclosures');

  const options = el('details', 'plan-options');
  options.open = optionsOpen;
  options.ontoggle = () => {
    if (options.isConnected) optionsOpen = options.open;
  };
  const fareLabel =
    state.fare === 'regional'
      ? s.planFareRegional
      : state.fare === 'ticket'
        ? s.planFareTicket
        : s.planFareAny;
  const customModes =
    state.fare === 'any' && state.groups.size > 0 && state.groups.size < MODE_GROUPS.length;
  const modesPart = customModes
    ? `, ${state.groups.size} mode${state.groups.size === 1 ? '' : 's'}`
    : '';
  options.classList.toggle('is-active', state.fare !== 'any' || customModes);
  const optionsSummary = el('summary', '');
  const serviceChip = el('span', 'plan-chip plan-disclosure-summary', `${fareLabel}${modesPart}`);
  const arrow = icon('chevron-down', 14);
  arrow.classList.add('plan-disclosure-chevron');
  serviceChip.appendChild(arrow);
  optionsSummary.append(el('span', 'sr-only', s.planFare), serviceChip);
  options.appendChild(optionsSummary);

  const optionsBody = el('div', 'plan-disclosure-body');

  /** A fare preset replaces the chips rather than constraining them: it is
   *  the answer to the same question, given more precisely. */
  const fareField = el('div', 'plan-fare-field');
  const fareHeading = el('span', 'plan-option-label', s.planFare);
  fareHeading.id = 'plan-fare-label';
  const help = el('details', 'plan-fare-help');
  const helpSummary = el('summary', '');
  helpSummary.append(fareHeading, document.createTextNode(' '), el('span', '', s.planFareHelp));
  help.append(helpSummary, el('p', '', s.planFareCoverage));
  const fares = el('div', 'row');
  fares.setAttribute('role', 'radiogroup');
  fares.setAttribute('aria-labelledby', fareHeading.id);
  for (const [value, label] of [
    ['any', s.planFareAny],
    ['ticket', s.planFareTicket],
    ['regional', s.planFareRegional],
  ] as const) {
    const option = el('label', 'plan-fare-option');
    const fare = el('input', 'plan-fare');
    fare.type = 'radio';
    fare.name = 'plan-fare';
    fare.value = value;
    fare.checked = state.fare === value;
    fare.onchange = () => {
      state.fare = value;
      host.persist();
      if (state.from && state.to) query();
      else redraw();
    };
    option.append(fare, el('span', '', label));
    fares.appendChild(option);
  }
  fareField.append(help, fares);
  optionsBody.appendChild(fareField);

  const modesField = el('div', 'plan-option-field');
  const modesHeading = el('span', 'plan-option-label', s.planModes);
  modesHeading.id = 'plan-modes-label';
  modesField.appendChild(modesHeading);
  const chips = el('div', 'row');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-labelledby', modesHeading.id);
  for (const group of MODE_GROUPS) {
    const on = state.groups.has(group.key);
    const chip = el('button', `chip${on ? ' on' : ''}`, group.label);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(on));
    chip.onclick = () => {
      if (state.groups.has(group.key)) state.groups.delete(group.key);
      else state.groups.add(group.key);
      if (!state.groups.size) state.groups = new Set(MODE_GROUPS.map((mode) => mode.key));
      host.persist();
      if (state.from && state.to) query();
      else redraw();
    };
    chips.appendChild(chip);
  }
  modesField.appendChild(chips);
  // Hidden rather than disabled: greyed-out chips would still claim a say the
  // preset has taken over, and hidden leaves their choice intact for "any".
  modesField.hidden = state.fare !== 'any';
  optionsBody.appendChild(modesField);
  options.appendChild(optionsBody);
  disclosures.appendChild(options);

  const cardSelect = el('select', 'plan-chip plan-bahncard');
  cardSelect.setAttribute('aria-label', s.planBahnCard);
  for (const cardId of ['none', 'bc25', 'bc50', 'bc100'] as const) {
    cardSelect.appendChild(new Option(s.planBahnCardOptions[cardId], cardId));
  }
  cardSelect.value = bahnCard;
  cardSelect.classList.toggle('is-active', bahnCard !== 'none');
  cardSelect.onchange = () => {
    bahnCard = cardSelect.value as BahnCard;
    saveBahnCard(bahnCard);
    redraw();
  };
  disclosures.appendChild(cardSelect);

  // --- bike ----------------------------------------------------------------
  const bikeDisclosure = el('details', 'plan-bike-disclosure');
  bikeDisclosure.open = bikeOpen;
  bikeDisclosure.ontoggle = () => {
    if (bikeDisclosure.isConnected) bikeOpen = bikeDisclosure.open;
  };
  const bikeSummary = el('summary', '');
  const bikeLabel = el('span', 'plan-disclosure-label');
  bikeLabel.append(icon('bike', 16), el('span', '', s.planBikeLabel));
  const bikeSummaryText = el('span', 'plan-disclosure-summary');
  const bikeChevron = icon('chevron-down', 14);
  bikeChevron.classList.add('plan-disclosure-chevron');
  bikeSummary.append(bikeLabel, document.createTextNode(' '), bikeSummaryText, bikeChevron);
  const syncBikeSummary = () => {
    const active = state.bikeMinutes > 0;
    bikeDisclosure.classList.toggle('is-active', active);
    bikeSummaryText.textContent = active
      ? s.planBikeActiveSummary(state.bikeMinutes, state.carriage)
      : s.planBikeOffSummary;
  };
  syncBikeSummary();
  bikeDisclosure.appendChild(bikeSummary);

  const bike = el('div', 'plan-disclosure-body plan-bike');
  bike.appendChild(el('p', 'muted plan-bike-hint', s.planBikeHint));

  const row = el('div', 'plan-slider');
  const slider = el('input', 'plan-range');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(BIKE_STEPS.length - 1);
  slider.step = '1';
  const stepIndex = Math.max(0, BIKE_STEPS.indexOf(state.bikeMinutes));
  slider.value = String(stepIndex);
  slider.setAttribute('aria-label', s.planBikeQuestion);

  const readout = el('span', 'plan-readout');
  const label = (m: number) => (m === 0 ? s.planBikeNone : s.planBikeMinutes(m));
  readout.textContent = label(state.bikeMinutes);
  slider.setAttribute('aria-valuetext', readout.textContent);

  // `input` moves the label as the thumb moves; only `change` - the release -
  // sends a request, so dragging across the range costs one search, not seven.
  slider.oninput = () => {
    const m = BIKE_STEPS[Number(slider.value)] ?? 0;
    readout.textContent = label(m);
    slider.setAttribute('aria-valuetext', readout.textContent);
  };
  slider.onchange = () => {
    state.bikeMinutes = BIKE_STEPS[Number(slider.value)] ?? 0;
    carriageBox.disabled = state.bikeMinutes === 0;
    if (carriageBox.disabled) {
      state.carriage = carriageBox.checked = false;
      note.hidden = true;
    }
    syncBikeSummary();
    host.persist();
    if (state.from && state.to) query();
  };
  row.append(slider, readout);
  bike.appendChild(row);

  const carriage = el('label', 'toggle');
  const carriageBox = el('input');
  carriageBox.type = 'checkbox';
  carriageBox.checked = state.carriage;
  carriageBox.disabled = state.bikeMinutes === 0;
  carriageBox.onchange = () => {
    state.carriage = carriageBox.checked;
    syncBikeSummary();
    host.persist();
    if (state.from && state.to) query();
    else redraw();
  };
  carriage.append(carriageBox, el('span', 'label', s.planCarriage));
  bike.appendChild(carriage);
  const note = el('p', 'muted', s.planCarriageNote);
  note.hidden = !state.carriage;
  bike.appendChild(note);
  bikeDisclosure.appendChild(bike);
  disclosures.appendChild(bikeDisclosure);
  if (state.travelMode === 'compare' && isBikeRoutingEnabled()) {
    disclosures.appendChild(buildBikeStylePanel(true));
  }
  if (state.travelMode === 'transit' || state.travelMode === 'compare') {
    box.appendChild(disclosures);
  }
  if (state.travelMode === 'bike' && isBikeRoutingEnabled()) {
    box.appendChild(buildBikeStylePanel(false));
  }

  // --- go ------------------------------------------------------------------
  // Picking a place or changing an option already searches, so this is only the
  // way to search typed text, and sits beside the time rather than on its own.
  const submit = el('button', 'plan-submit', s.planSubmit);
  submit.type = 'button';
  submit.onclick = () => {
    optionsOpen = bikeOpen = false;
    options.open = bikeDisclosure.open = false;
    void submitForm();
  };
  whenHead.appendChild(submit);
  const submitNote = el('p', 'muted plan-submit-note');
  submitNote.setAttribute('role', 'status');
  box.append(submitNote);
  paintSubmit(box);

  return box;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/**
 * What you would be on, each part as wide as its share of the journey, with the
 * waits between as gaps. The walk inside a change is part of its gap, and the
 * change is told in words.
 */
function modeStrip(itinerary: Itinerary): HTMLElement {
  const s = t();
  const strip = el('div', 'itin-strip');
  const view = journeyView(itinerary);
  const inChange = new Set(view.interchanges.flatMap((c) => c.connectionIndices));

  for (const { index, minutes } of legBar(itinerary.legs, inChange)) {
    if (index === null) {
      const wait = el('span', 'itin-wait');
      wait.setAttribute('aria-hidden', 'true');
      wait.style.flexGrow = String(minutes);
      strip.appendChild(wait);
      continue;
    }
    const { leg, number, colour } = view.legs[index];
    let part: HTMLElement;
    const bar = el('span', 'itin-bar');
    if (!leg.transit) {
      part = el('span', `itin-part itin-street ${isBike(leg) ? 'is-bike' : 'is-walk'}`);
      part.append(isBike(leg) ? bikeGlyph() : walkGlyph(), bar);
      part.setAttribute('role', 'img');
      part.title = `${isBike(leg) ? s.planBikeLeg : s.planWalk} ${minutes} min`;
      part.setAttribute('aria-label', part.title);
    } else {
      const name = (leg.line || leg.mode).replace(/\s*\(\d+\)$/, '');
      part = el('span', 'itin-part');
      bar.style.background = colour;
      part.append(el('span', 'itin-long', name), bar);
      if (leg.from.track)
        part.appendChild(el('span', 'itin-platform', platformText(leg.from.track, leg.from)));
      part.title = `${number}, ${leg.line || leg.mode}`;
    }
    part.style.flexGrow = String(minutes);
    strip.appendChild(part);
  }

  return strip;
}

function stationLabel(name: string): string {
  return name === 'START' || name === 'END'
    ? resolvePlaceName(name, name === 'START' ? host.state.from?.name : host.state.to?.name)
    : name;
}

function changePlace(change: Interchange): string {
  return change.label === change.arrival.name
    ? stationLabel(change.arrival.name)
    : `${stationLabel(change.arrival.name)} → ${stationLabel(change.departure.name)}`;
}

/** German time's offset at `date`, signed as `getTimezoneOffset` signs it. */
const berlinOffset = (date: Date) =>
  (Math.floor(date.getTime() / 60_000) * 60_000 -
    Date.parse(`${toDateInput(date)}T${toTimeInput(date)}:00Z`)) /
  60_000;

/** How the journey goes together, in the words of the time there is to change. */
function changesText(itinerary: Itinerary): string {
  const s = t();
  const { interchanges } = journeyView(itinerary);
  const riding =
    itinerary.bikeSeconds > 0 ? s.planRiding(formatDuration(itinerary.bikeSeconds)) : '';
  const mixed = itinerary.legs.some((leg) => !leg.transit && leg.mode !== 'WALK');
  let text: string;
  if (!interchanges.length) text = mixed ? s.planNoTransitChanges : s.planDirect;
  else {
    const state = changesState(interchanges);
    if (state.kind === 'gone') text = s.planChangeGone;
    else if (state.kind === 'short')
      text = s.planChangeShort(state.minutes, state.walk, changePlace(state.change), state.others);
    else if (state.kind === 'unknown') text = s.planTransfers(interchanges.length);
    else if (interchanges.length === 1)
      text = s.planToChange(state.minutes[0], changePlace(interchanges[0]));
    else text = s.planToChangeEach(state.minutes);
  }
  return [text, riding].filter(Boolean).join(', ');
}

/** The scores of a journey, or null while there are none to speak of. */
function reliabilityOf(itinerary: Itinerary): JourneyReliability | null {
  return !itinerary.direct &&
    punctualityData &&
    !punctualityPending &&
    !scoresMissing(itinerary, punctualityData)
    ? assessItineraryReliability(itinerary, punctualityData)
    : null;
}

function punctualityColour(onTime: number): string {
  const scaled = Math.min(1, Math.max(0, (onTime - 0.5) / 0.5));
  const hue = Math.round(scaled * 120);
  return `hsl(${hue} 70% 42%)`;
}

/** Late enough that past punctuality says nothing about today. */
const offTimetable = (leg: Leg): boolean =>
  !!punctualityData && offToday(leg, punctualityData.onTimeThresholdMin);

/** A row's figure from past data, said to be that where today already differs. */
function verdictText(verdict: RowVerdict, past: boolean): string {
  const s = t();
  const record =
    verdict.kind === 'catch'
      ? s.planRowCatch(verdict.percents)
      : s.planLegOnTime(verdict.percents[0]);
  return past && verdict.kind === 'onTime' ? s.planUsually(record) : record;
}

/** One end of a journey in the list: the planned time struck through beside the live one. */
function rowTime({ planned, time, state }: StopTiming, tz: string | null): Node {
  const s = t();
  const clock = clockAt(time!, tz);
  if (state === 'planned' || state === 'onTime') return document.createTextNode(clock);
  const out = document.createDocumentFragment();
  out.append(
    el('span', 'sr-only', s.planPlannedSpoken),
    el('s', 'itin-was', clockAt(planned!, tz)),
    el('span', 'sr-only', s.planExpectedSpoken),
    ' ',
    el('strong', `leg-clock is-${state}`, clock),
  );
  return out;
}

/** How late or early the journey runs, in words, or null if on time or unknown. */
function rowStatus({ from, to }: JourneyTiming): HTMLElement | null {
  const s = t();
  const line = el('div', 'itin-running');
  const say = (timing: StopTiming, words: (how: string) => string) => {
    if (timing.state !== 'late' && timing.state !== 'early') return;
    const off = timing.state === 'late' ? s.planDelayed : s.planEarly;
    line.appendChild(el('span', `leg-status is-${timing.state}`, words(off(timing.minutes))));
  };
  say(from, s.planLeaves);
  say(to, s.planArrives);
  return line.childElementCount ? line : null;
}

/** Our estimate in words, which say that it is one. */
function estimateLine(estimates: { how: string; warn: boolean }[]): HTMLElement | null {
  const s = t();
  if (!estimates.length) return null;
  const warn = estimates.some((estimate) => estimate.warn);
  const said = s.planEstimate(estimates.map(({ how }) => how).join(', '));
  return el(
    'span',
    `leg-estimate${warn ? ' is-likely' : ''}`,
    warn ? s.planEstimateLikelyLate(said) : said,
  );
}

/** How late we expect the journey to leave and to arrive, as far as the estimates reach. */
function rowEstimate(itinerary: Itinerary, broken: boolean): HTMLElement | null {
  const s = t();
  const now = new Date();
  const services = itinerary.legs.filter((leg) => leg.transit);
  if (!services.length || services.some((leg) => leg.cancelled)) return null;
  const say = (estimate: DelayEstimate | null, words: (how: string) => string) =>
    estimate ? [{ how: words(s.planEstimated(estimate.minutes)), warn: estimate.warn }] : [];
  return estimateLine([
    ...say(currentEstimate(services[0], 'from', now), s.planEstimateLeaves),
    // Nobody arrives by a change that no longer works.
    ...(broken
      ? []
      : say(currentEstimate(services[services.length - 1], 'to', now), s.planEstimateArrives)),
  ]);
}

/** What the estimates are and are not, or when to expect one. */
function estimateNotes(itinerary: Itinerary): HTMLElement | null {
  const s = t();
  const now = new Date();
  const any = itinerary.legs.some(
    (leg) => currentEstimate(leg, 'from', now) ?? currentEstimate(leg, 'to', now),
  );
  if (!any)
    return estimateLater(itinerary, now) ? el('p', 'itin-evidence', s.planEstimateLater) : null;
  const fold = el('details', 'journey-instructions');
  keepFold(fold, foldKey(itinerary, 'estimate'));
  const summary = el('summary', '', s.planEstimateAbout);
  summary.dataset.keep = 'estimate';
  fold.append(summary, ...s.planEstimateNotes.map((note) => el('p', 'journey-colour-note', note)));
  const until = learnedUntil();
  if (until) {
    const source = el('p', 'journey-colour-note', `${s.planEstimateLearned(until)} `);
    const link = el('a', '', s.planEstimateSource);
    link.href = 'https://huggingface.co/datasets/piebro/deutsche-bahn-data';
    link.target = '_blank';
    link.rel = 'noopener';
    source.append(link);
    fold.append(source);
  }
  return fold;
}

/** The planned time, and the live one under it when they differ. */
function timeCell(place: LegPlace, live: boolean): HTMLElement {
  const s = t();
  const cell = el('span', 'leg-time');
  const { planned, time, state } = stopTiming(place, live);
  if (!time) return cell;
  const clock = clockAt(time, place.tz);
  if (!planned || state === 'planned' || state === 'onTime') {
    cell.append(el('span', state === 'onTime' ? 'leg-clock is-onTime' : 'leg-clock', clock));
    return cell;
  }
  cell.append(
    el('span', 'sr-only', s.planPlannedSpoken),
    el('s', 'leg-clock', clockAt(planned, place.tz)),
    el('span', 'sr-only', s.planExpectedSpoken),
    el('strong', `leg-clock is-${state}`, clock),
  );
  return cell;
}

function platformPill(place: LegPlace): HTMLElement | null {
  const s = t();
  const { track, scheduledTrack } = place;
  if (!track) return null;
  const changed = !!scheduledTrack && platformMoved(track, scheduledTrack);
  const pill = el('span', `platform${changed ? ' is-changed' : ''}`);
  pill.appendChild(el(place.trackUsual ? 'span' : 'strong', '', platformText(track, place)));
  if (changed) pill.append(' ', el('span', 'platform-was', s.planPlatformChanged(scheduledTrack)));
  return pill;
}

/**
 * A stop of the journey: its name, its platform, and how the live time compares.
 * `leg` is the service calling there, or null where none does.
 */
function stopLine(
  name: string,
  place: LegPlace,
  live: boolean,
  leg: Leg | null,
  estimate: DelayEstimate | null = null,
): HTMLElement {
  const s = t();
  const line = el('div', 'leg-stop');
  const label = el('span', 'leg-place', name);
  line.appendChild(label);
  if (leg) {
    const pill = platformPill(place);
    if (pill) line.appendChild(pill);
    // Said only of trains: a bus stop has no platform to be missing.
    else if (platformExpected(leg))
      line.appendChild(el('span', 'platform is-missing', s.planPlatformUnknown));
  }
  const { state, minutes } = stopTiming(place, live);
  if (state !== 'planned')
    label.append(
      ' ',
      el(
        'span',
        `leg-status is-${state}`,
        state === 'onTime'
          ? s.planOnTime
          : state === 'late'
            ? s.planDelayed(minutes)
            : s.planEarly(minutes),
      ),
    );
  const expected =
    estimate && estimateLine([{ how: s.planEstimated(estimate.minutes), warn: estimate.warn }]);
  if (expected) line.appendChild(expected);
  return line;
}

/** Key of a fold in the open journey, whose row a redraw builds anew. */
const foldKey = (itinerary: Itinerary, part: string) => `${journeyIdentity(itinerary)}#${part}`;

function keepFold(details: HTMLDetailsElement, key: string): void {
  details.dataset.fold = key;
  details.open = openFolds.has(key);
  details.ontoggle = () => {
    if (!details.isConnected) return;
    if (details.open) openFolds.add(key);
    else openFolds.delete(key);
  };
}

/** Says so where a service has only its planned times. */
const plannedNote = (leg: Leg) => (leg.realTime || leg.cancelled ? '' : t().planPlannedTimes);

function pendingDeparture(leg: Leg, now: number): boolean {
  const arrival = leg.to.actual ?? leg.to.scheduled;
  return (
    platformExpected(leg) &&
    leg.from.stopId?.startsWith('de-') === true &&
    !leg.cancelled &&
    !!arrival &&
    +arrival > now &&
    departureUnconfirmed(leg.from, now)
  );
}

function stopsOnTheWay(leg: Leg, key: string): HTMLElement {
  const s = t();
  const fold = el('details', 'leg-stops');
  keepFold(fold, key);
  const summary = el('summary', '');
  summary.dataset.keep = key;
  const chevron = icon('chevron-down', 16);
  chevron.classList.add('plan-disclosure-chevron');
  summary.append(
    el('span', '', `${formatDuration(leg.seconds)}, ${s.planStops(leg.intermediateStops.length)}`),
    chevron,
  );
  const planned = plannedNote(leg);
  if (planned) summary.append(' ', el('span', 'leg-sub', planned));
  const list = el('ol', 'leg-stop-list');
  for (const stop of leg.intermediateStops) {
    const row = el('li', stop.cancelled ? 'is-cancelled' : '');
    const live = leg.realTime && !stop.cancelled && !leg.cancelled;
    row.append(timeCell(stop, live), el('span', 'leg-stop-name', stop.name));
    if (stop.cancelled) row.appendChild(el('span', 'flag flag-bad', s.planCancelled));
    list.appendChild(row);
  }
  fold.append(summary, list);
  return fold;
}

const lineName = (leg: Leg) => leg.line || leg.mode;

let boardingTipSeq = 0;

interface BoardingTipController {
  contains: (target: EventTarget | null) => boolean;
  containsFocus: (target: EventTarget | null) => boolean;
  dismiss: () => void;
}
let activeBoardingTip: BoardingTipController | null = null;
let boardingTipEventsBound = false;

function bindBoardingTipDismissal(): void {
  if (boardingTipEventsBound) return;
  boardingTipEventsBound = true;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') activeBoardingTip?.dismiss();
  });
  document.addEventListener('pointerdown', (event) => {
    const active = activeBoardingTip;
    if (active && !active.contains(event.target)) active.dismiss();
  });
  document.addEventListener('focusin', (event) => {
    const active = activeBoardingTip;
    if (active && !active.containsFocus(event.target)) active.dismiss();
  });
}

/** One open tooltip at a time, with hover, focus, click, tap and Escape. */
function bindBoardingTooltip(root: HTMLElement, more: HTMLButtonElement, tip: HTMLElement): void {
  bindBoardingTipDismissal();
  let open = false;
  let pinned = false;
  let focusOpen = false;
  let pointerInside = false;
  let hideTimer: number | undefined;

  const render = () => {
    tip.classList.toggle('is-open', open);
    more.setAttribute('aria-expanded', String(open));
  };
  const clearTimer = () => {
    if (hideTimer === undefined) return;
    window.clearTimeout(hideTimer);
    hideTimer = undefined;
  };
  const controller: BoardingTipController = {
    contains: (target) => target instanceof Node && (more.contains(target) || tip.contains(target)),
    containsFocus: (target) => target instanceof Node && root.contains(target),
    dismiss: () => {
      clearTimer();
      open = false;
      pinned = false;
      focusOpen = false;
      render();
      if (activeBoardingTip === controller) activeBoardingTip = null;
    },
  };
  const show = () => {
    clearTimer();
    if (activeBoardingTip && activeBoardingTip !== controller) activeBoardingTip.dismiss();
    activeBoardingTip = controller;
    open = true;
    render();
  };
  const hideIfIdle = () => {
    if (!open || pinned || focusOpen || pointerInside) return;
    open = false;
    render();
    if (activeBoardingTip === controller) activeBoardingTip = null;
  };
  const scheduleHide = () => {
    clearTimer();
    hideTimer = window.setTimeout(() => {
      hideTimer = undefined;
      hideIfIdle();
    }, 150);
  };
  root.onpointerenter = (event) => {
    if (event.pointerType !== 'mouse') return;
    clearTimer();
    pointerInside = true;
  };
  root.onpointerleave = (event) => {
    if (event.pointerType !== 'mouse') return;
    pointerInside = false;
    scheduleHide();
  };
  more.onpointerenter = (event) => {
    if (event.pointerType !== 'mouse') return;
    clearTimer();
    pointerInside = true;
    if (!open) show();
  };
  tip.onpointerdown = (event) => event.preventDefault();
  more.onclick = (event) => {
    const fromKeyboard = event.detail === 0;
    if (!open || (!fromKeyboard && pointerInside && !pinned)) {
      pinned = true;
      show();
    } else {
      controller.dismiss();
    }
  };
  more.onfocus = () => {
    if (more.matches(':focus-visible')) {
      focusOpen = true;
      show();
    }
  };
  more.onblur = () => {
    focusOpen = false;
    pinned = false;
    hideIfIdle();
  };
  render();
}

/**
 * Boarding facts for a rail leg: availability and the DB handoff stay
 * visible, while conditions, equipment and the operator sit in a tooltip.
 */
function boardingDetail(leg: Leg, details: BoardingDetails): HTMLElement {
  const s = t();
  const section = el('section', 'leg-boarding');
  section.setAttribute('aria-label', s.planBoarding);

  const availability = el('div', 'leg-boarding-availability');
  const fact = (label: string, value: string, kind: string) => {
    const item = el('span', `leg-boarding-fact is-${kind}`);
    item.append(
      el('span', 'leg-boarding-key', label),
      ' ',
      el('span', `leg-boarding-status is-${kind}`, value),
    );
    return item;
  };
  const bikes = details.bikes.conflict
    ? fact(s.planBoardingBikes, s.planBoardingConflict, 'warn')
    : details.bikes.status === 'yes'
      ? fact(s.planBoardingBikes, s.planBoardingCarried, 'yes')
      : details.bikes.status === 'no'
        ? fact(s.planBoardingBikes, s.planBoardingNotCarried, 'no')
        : fact(s.planBoardingBikes, s.planBoardingNotPublished, 'unknown');
  const wheelchair =
    details.wheelchair.status === 'yes'
      ? fact(s.planBoardingWheelchair, s.planBoardingAccessible, 'yes')
      : fact(s.planBoardingWheelchair, s.planBoardingNotPublished, 'unknown');
  availability.append(bikes, wheelchair);
  section.appendChild(availability);

  const list = el('dl', 'leg-boarding-list');
  const addRow = (label: string, value: string, missing = false) => {
    const row = el('div', 'leg-boarding-row');
    const dd = el('dd', missing ? 'is-missing' : '');
    dd.textContent = value;
    row.append(el('dt', '', label), ' ', dd);
    list.appendChild(row);
  };
  const reservation =
    details.reservation === 'not_required'
      ? s.planReservationNotRequired
      : details.reservation === 'may_be_required'
        ? s.planReservation
        : s.planReservationUnknown;
  const conditionNotes = [
    ...new Set(
      details.conditions.flatMap((note) =>
        details.bikes.conflict && isBikeRestrictionNote(note)
          ? [note === '91' ? s.planBoardingConflictBikes : s.planBoardingConflictBikesMayNot]
          : noteTexts([note]),
      ),
    ),
  ];
  addRow(s.planBoardingConditions, [reservation, ...conditionNotes].join(', '));

  const equipment = noteTexts(details.equipment);
  addRow(
    s.planBoardingEquipment,
    equipment.length ? equipment.join(', ') : s.planBoardingNotPublished,
    equipment.length === 0,
  );
  if (leg.operator) addRow(s.operator, leg.operator);

  const tipId = `leg-boarding-tip-${++boardingTipSeq}`;
  const tip = el('div', 'leg-boarding-tip');
  tip.id = tipId;
  tip.setAttribute('role', 'tooltip');
  tip.appendChild(list);

  const more = el('button', 'leg-boarding-more');
  more.type = 'button';
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-controls', tipId);
  more.setAttribute('aria-describedby', tipId);
  more.append(icon('info-circle', 13), el('span', '', s.planBoardingDetails));
  bindBoardingTooltip(section, more, tip);
  const moreWrap = el('div', 'leg-boarding-more-wrap');
  moreWrap.append(more, tip);
  const meta = el('div', 'leg-boarding-meta');
  meta.appendChild(moreWrap);

  const handoff = el('div', 'leg-boarding-handoff');
  const link = (url: string, label: string) => {
    const a = document.createElement('a');
    a.className = 'leg-boarding-link';
    a.href = url;
    a.rel = 'noopener noreferrer';
    a.target = '_blank';
    a.textContent = label;
    return a;
  };
  if (leg.url) handoff.appendChild(link(leg.url, leg.operator || leg.url));
  if (isGermanStop(leg.from) && isGermanStop(leg.to)) {
    const departure = leg.from.actual ?? leg.from.scheduled;
    const search = departure ? dbBookingSearch(leg.from, leg.to, departure) : null;
    if (search) handoff.appendChild(link(search.url, s.planBoardingCheck));
  }
  if (handoff.childElementCount) meta.appendChild(handoff);
  section.appendChild(meta);
  return section;
}

function legDetail(
  { leg, index, number, colour, textColour }: JourneyLeg,
  /** Whether to say where it arrives. The last leg leaves that to the journey's end. */
  arrival: boolean,
  /** Whether the leg before has just named the stop this walk sets off from. */
  named: boolean,
  stopsKey: string,
  rel?: LegReliability,
): HTMLElement {
  const s = t();
  const li = el('li', `leg${leg.transit ? '' : ' leg-street'}`);
  li.dataset.leg = String(index);
  // Times of a service that will not run compare with nothing.
  const pending = pendingDeparture(leg, Date.now());
  const live = leg.transit && leg.realTime && !leg.cancelled && !pending;

  li.appendChild(named ? el('span', 'leg-time') : timeCell(leg.from, live));

  const mark = el('span', 'leg-mark');
  mark.style.background = colour;
  li.appendChild(mark);

  const body = el('div', 'leg-body');
  const title = el('button', 'leg-title leg-select');
  title.type = 'button';
  title.dataset.focusKind = 'leg';
  title.dataset.focusIndex = String(index);
  title.dataset.keep = `leg:${index}`;
  title.setAttribute('aria-pressed', 'false');
  title.setAttribute(
    'aria-label',
    s.planShowLeg(number, leg.line || (isBike(leg) ? s.planBikeLeg : s.planWalk)),
  );
  title.onclick = () => selectPart({ kind: 'leg', index });

  if (leg.transit) {
    const badge = el('span', 'badge', `${number}, ${lineName(leg)}`);
    badge.style.background = colour;
    badge.style.color = textColour;
    title.append(badge);
    if (leg.headsign) title.append(el('span', 'leg-dest', `→ ${placeName(leg.headsign)}`));
  } else {
    title.appendChild(isBike(leg) ? bikeGlyph() : walkGlyph());
    const distance = leg.metres !== null ? `, ${formatDistance(leg.metres)}` : '';
    title.append(
      el(
        'span',
        'leg-dest',
        `${isBike(leg) ? s.planBikeLeg : s.planWalk} ${formatDuration(leg.seconds)}${distance}`,
      ),
    );
  }
  if (leg.from.name && !named)
    body.appendChild(
      stopLine(
        placeName(leg.from.name),
        leg.from,
        live,
        leg.transit ? leg : null,
        currentEstimate(leg, 'from', new Date()),
      ),
    );
  body.appendChild(title);

  // The facts a rider with a bike actually needs, and the one the API
  // cannot give honestly is said as not-given rather than as no.
  if (leg.transit) {
    const boarding = boardingDetails(leg);
    const facts = el('div', 'leg-facts');
    facts.appendChild(
      leg.intermediateStops.length
        ? stopsOnTheWay(leg, stopsKey)
        : el(
            'span',
            'leg-sub',
            [formatDuration(leg.seconds), plannedNote(leg)].filter(Boolean).join(', '),
          ),
    );
    const flags = el('div', 'leg-flags');
    if (leg.cancelled) flags.appendChild(el('span', 'flag flag-bad', s.planCancelled));
    else if (pending) flags.appendChild(el('span', 'flag', s.departureUnconfirmed));
    if (!boarding) {
      if (leg.bikesAllowed === true)
        flags.appendChild(el('span', 'flag flag-yes', s.planBikesCarried));
      else if (host.state.bikeMinutes > 0)
        flags.appendChild(el('span', 'flag', s.planBikesUnknown));
      if (leg.reservation === 'may_be_required')
        flags.appendChild(el('span', 'flag', s.planReservation));
    }
    if (rel?.scored && rel.onTime !== null) {
      const pct = Math.round(rel.onTime * 100);
      const pill = el('span', 'flag flag-reliability');
      const dot = el('span', 'punct-swatch');
      dot.style.backgroundColor = punctualityColour(rel.onTime);
      // Today's running outranks the record, which is then said to be one.
      if (offTimetable(leg)) pill.append(el('span', '', s.planUsually(s.planLegOnTime(pct))));
      else pill.append(dot, el('span', '', s.planLegOnTime(pct)));
      const stationHint = [rel.fromStation, rel.toStation].filter(Boolean).join(' → ');
      if (stationHint) pill.title = stationHint;
      flags.appendChild(pill);
    }
    if (!boarding) {
      if (leg.url) {
        const a = document.createElement('a');
        a.className = 'flag flag-link';
        a.href = leg.url;
        a.rel = 'noopener';
        a.target = '_blank';
        a.textContent = leg.operator || leg.url;
        flags.appendChild(a);
      } else if (leg.operator) {
        flags.appendChild(el('span', 'flag flag-quiet', leg.operator));
      }
    }
    if (flags.childElementCount) facts.appendChild(flags);
    body.appendChild(facts);
    if (boarding) body.appendChild(boardingDetail(leg, boarding));
    const trip = el('button', 'button plan-view-trip', s.planViewTripStops);
    trip.type = 'button';
    trip.dataset.keep = `trip-open:${index}`;
    trip.onclick = () => openTripStops(index, trip.dataset.keep!);
    body.appendChild(trip);
    const notes = noteTexts(boarding ? boarding.otherNotes : leg.notes);
    if (notes.length) body.appendChild(el('div', 'leg-note', notes.join(', ')));
    for (const d of onLeg(leg)) body.append(disruptionFold(leg, d, `${stopsKey}:${d.id}`));
  }

  li.appendChild(body);
  if (leg.transit && arrival) {
    li.classList.add('has-arrival');
    const arrives = el('div', 'leg-body leg-arrival');
    const estimate = currentEstimate(leg, 'to', new Date());
    arrives.appendChild(stopLine(placeName(leg.to.name), leg.to, live, leg, estimate));
    li.append(timeCell(leg.to, live), arrives);
  }
  return li;
}

/** A stop's name, with the router's START and END read as the places searched for. */
function placeName(name: string): string {
  return resolvePlaceName(
    name,
    /^\s*start\s*$/i.test(name) ? host.state.from?.name : host.state.to?.name,
  );
}

function formatDistance(metres: number): string {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

function selectPart(focus: Exclude<JourneyFocus, null>): void {
  focusedPart =
    focusedPart?.kind === focus.kind && focusedPart.index === focus.index ? null : focus;
  host.onFocus(focusedPart);
  syncFocusedPart();
}

function syncFocusedPart(): void {
  for (const button of mount?.querySelectorAll<HTMLButtonElement>('[data-focus-kind]') ?? []) {
    const selected =
      button.dataset.focusKind === focusedPart?.kind &&
      Number(button.dataset.focusIndex) === focusedPart?.index;
    button.setAttribute('aria-pressed', String(selected));
    button.closest('li')?.classList.toggle('is-focused', selected);
  }
}

/**
 * One change. Enough time and nothing moved takes a line or two, since the stops
 * above and below already say where and when; anything to worry about opens up.
 */
function interchangeDetail(
  itinerary: Itinerary,
  change: Interchange,
  lookup: MissedLookup | null,
  transfer?: TransferReliability,
): HTMLElement {
  const s = t();
  const platforms = transferPlatforms(change);
  const minutes = changeMinutes(change);
  const planned = plannedChangeMinutes(change);
  const room = changeRoom(change);
  const cancelled = [change.arrivalIndex, change.departureIndex]
    .map((i) => itinerary.legs[i])
    .find((leg) => leg.cancelled);
  const moved = retimed(change);
  const bad = !!cancelled || room === 'gone' || room === 'short';
  const tight = !bad && room === 'tight';
  const full = bad || tight || moved || platforms.arrivalChanged || platforms.departureChanged;

  const row = el(
    'li',
    `interchange${full ? '' : ' is-compact'}${bad ? ' is-bad' : tight ? ' is-tight' : ''}`,
  );
  row.dataset.change = String(change.number);
  const button = el('button', 'interchange-select');
  button.type = 'button';
  button.dataset.focusKind = 'change';
  button.dataset.focusIndex = String(change.number);
  button.dataset.keep = `change:${change.number}`;
  button.setAttribute('aria-pressed', 'false');
  button.onclick = () => selectPart({ kind: 'change', index: change.number });

  const head = el('span', 'interchange-head');
  const number = el('span', 'interchange-number', String(change.number));
  number.setAttribute('aria-hidden', 'true');
  const lead = el('span', 'interchange-lead');
  const walk = walkMinutes(change);
  if (cancelled) lead.textContent = s.planChangeCancelled(lineName(cancelled));
  else if (room === 'gone') lead.textContent = s.planChangeGone;
  else if (minutes === null) lead.textContent = s.planChangeHere;
  else if (full && room !== 'ok') lead.textContent = s.planChangeSpare(minutes, walk);
  else lead.textContent = s.planChangeTime(minutes);
  head.append(
    number,
    el('span', 'sr-only', `${s.planChange(change.number, changePlace(change))}. `),
  );
  if (bad || tight) head.appendChild(icon('alert-triangle', 16));
  head.appendChild(lead);
  button.appendChild(head);

  if (full && !cancelled) {
    const strip = el('span', 'interchange-transfer');
    const buildEnd = (
      kind: 'arr' | 'dep',
      label: string,
      place: LegPlace,
      live: boolean,
    ): HTMLElement => {
      const end = el('span', `interchange-end is-${kind}`);
      const time = timeCell(place, live);
      if (!time.childElementCount) time.textContent = s.planTimeUnknown;
      end.append(el('span', 'interchange-end-label', label), ' ', time);
      const pill = platformPill(place);
      if (pill) end.append(' ', pill);
      return end;
    };
    const arrow = el('span', 'interchange-arrow', '→');
    arrow.setAttribute('aria-hidden', 'true');
    strip.append(
      buildEnd('arr', s.planArrival, change.arrival, change.arrivalLive),
      arrow,
      buildEnd('dep', s.planDeparture, change.departure, change.departureLive),
    );
    button.appendChild(strip);
  }

  const meta = el('span', 'interchange-meta');
  // Zero metres is how the router says it has no path, not that there is none.
  const distance = change.walkingMetres ? formatDistance(change.walkingMetres) : '';
  const saidWalk = full && room !== 'ok' && room !== 'gone' && walk > 0 && !cancelled;
  if (change.hasWalking && (!saidWalk || distance)) {
    const item = el('span', 'interchange-walk');
    item.append(
      icon('walk', 14),
      el('span', '', saidWalk ? s.planOnFoot(distance) : s.planWalkFor(walk, distance)),
    );
    meta.appendChild(item);
  }
  if (platforms.samePlatform)
    meta.appendChild(el('span', 'interchange-same-platform', s.planSamePlatform));
  if (moved && planned !== null && !cancelled)
    meta.appendChild(el('span', 'interchange-was', s.planChangeWas(planned)));
  if (transfer && transfer.catchProbability !== null && !cancelled && !shorterThanWalk(change)) {
    if (moved) meta.appendChild(el('span', 'interchange-catch is-unknown', s.planCatchRetimed));
    else {
      const past = itinerary.legs.some(offTimetable);
      const chance = s.planCatchIt(Math.round(transfer.catchProbability * 100));
      meta.appendChild(el('span', `interchange-catch is-${past ? 'past' : transfer.risk}`, chance));
    }
  }
  const margin = cancelled ? null : forecastTransferMargin(change, ageOf(itinerary), new Date());
  if (margin !== null) {
    meta.appendChild(el('span', 'interchange-forecast', s.planCatchForecast(margin)));
  }
  if (meta.childElementCount) button.appendChild(meta);

  row.appendChild(button);
  if (lookup) row.appendChild(missedBlock(itinerary, lookup));
  return row;
}

// ---------------------------------------------------------------------------
// What broke
// ---------------------------------------------------------------------------

function problemText(itinerary: Itinerary, problem: JourneyProblem): string {
  const s = t();
  const leg = itinerary.legs[problem.legIndex];
  const clock = (place: LegPlace) => {
    const at = place.actual ?? place.scheduled;
    return at ? clockAt(at, place.tz) : s.planTimeUnknown;
  };
  if (problem.kind === 'cancelled') {
    // The plan is what the rider knows it by; a cancelled service has no other time.
    const { scheduled, actual, tz } = leg.from;
    const at = scheduled ?? actual;
    return s.planAlertCancelled(
      lineName(leg),
      placeName(leg.from.name),
      at ? clockAt(at, tz) : s.planTimeUnknown,
    );
  }
  const { change } = problem;
  return problem.kind === 'gone'
    ? s.planAlertGone(change.number, clock(change.arrival), lineName(leg), clock(change.departure))
    : s.planAlertShort(change.number, changeMinutes(change)!, walkMinutes(change));
}

function journeyAlert(
  itinerary: Itinerary,
  problems: readonly JourneyProblem[],
  lookup: MissedLookup | null,
): HTMLElement {
  const box = el('section', 'journey-alert');
  const text = el('div', 'journey-alert-text');
  for (const problem of problems) text.appendChild(el('p', '', problemText(itinerary, problem)));
  box.append(icon('alert-triangle', 20), text);
  if (lookup) box.appendChild(missedBlock(itinerary, lookup));
  return box;
}

// ---------------------------------------------------------------------------
// A missed change
// ---------------------------------------------------------------------------

/** Where a rider would look for something else, from when, and instead of what. */
interface MissedLookup {
  key: string;
  from: LegPlace;
  after: Date;
  gone: Leg;
  /** What the button says. */
  ask: string;
}

function lookupForChange(itinerary: Itinerary, change: Interchange): MissedLookup | null {
  const s = t();
  const gone = itinerary.legs[change.departureIndex];
  const arrives = change.arrival.actual ?? change.arrival.scheduled;
  // Nothing to wait for on a cancelled service: go as soon as you are there.
  const after =
    gone.cancelled && arrives
      ? new Date(arrives.getTime() + change.walkingSeconds * 1000)
      : earliestAfterMissed(change);
  if (!after) return null;
  return {
    key: `${journeyIdentity(itinerary)}#${change.number}#${change.departure.stopId ?? ''}`,
    from: change.departure,
    after,
    gone,
    ask: gone.cancelled
      ? s.planFindOther
      : changeRoom(change) === 'gone'
        ? s.planFindLater
        : s.planIfMissed,
  };
}

function lookupForProblem(itinerary: Itinerary, problem: JourneyProblem): MissedLookup | null {
  const s = t();
  if (problem.change) {
    const lookup = lookupForChange(itinerary, problem.change);
    return (
      lookup && { ...lookup, ask: problem.kind === 'cancelled' ? s.planFindOther : s.planFindLater }
    );
  }
  const gone = itinerary.legs[problem.legIndex];
  const after = gone.from.scheduled ?? gone.from.actual;
  return (
    after && {
      key: `${journeyIdentity(itinerary)}#0`,
      from: gone.from,
      after,
      gone,
      ask: s.planFindOther,
    }
  );
}

/** On a journey under way the replacement still has to be catchable now. */
function missedDepartureFloor(itinerary: Itinerary, requested: number): number {
  const now = new Date();
  return isCurrent(itinerary, now) ? Math.max(requested, +now) : requested;
}

function expiredMissed(entry: Missed | undefined, itinerary: Itinerary): boolean {
  return (
    entry?.status === 'done' &&
    !!entry.next &&
    +entry.next.start < missedDepartureFloor(itinerary, entry.after)
  );
}

/** The replacement service for this change, with a manual lookup on other changes. */
function missedBlock(itinerary: Itinerary, lookup: MissedLookup): HTMLElement {
  const block = el('div', 'missed');
  block.dataset.missed = lookup.key;
  block.dataset.keep = `missed:${lookup.key}`;
  const entry = missed.get(lookup.key);
  const requested = +lookup.after;
  // Retiming changes the question. A replacement already under way is unusable.
  if (entry && (entry.after !== requested || expiredMissed(entry, itinerary))) {
    if (entry.status === 'loading') entry.ac.abort();
    missed.delete(lookup.key);
  }
  fillMissed(block, itinerary, lookup);
  return block;
}

function fillMissed(block: HTMLElement, itinerary: Itinerary, lookup: MissedLookup): void {
  const s = t();
  const entry = missed.get(lookup.key);
  // One live region for the life of the block: a screen reader speaks a change
  // to it, and often says nothing of a region that arrives already filled.
  let out = block.querySelector<HTMLElement>('.missed-text');
  if (!out) {
    out = el('div', 'missed-text');
    out.setAttribute('role', 'status');
    block.appendChild(out);
  }
  out.innerHTML = '';
  block.querySelector('.missed-ask')?.remove();
  if (!entry || entry.status === 'error') {
    if (entry) out.textContent = entry.message;
    const ask = el('button', 'missed-ask', entry ? s.planTryAgain : lookup.ask);
    ask.type = 'button';
    ask.onclick = () => askMissed(itinerary, lookup);
    block.appendChild(ask);
  } else if (entry.status === 'loading') out.textContent = s.planLoading;
  else out.textContent = missedText(itinerary, lookup, entry.next);
}

function missedText(itinerary: Itinerary, lookup: MissedLookup, next: Itinerary | null): string {
  const s = t();
  const legs = next?.legs.filter((l) => l.transit) ?? [];
  const first = legs[0];
  if (!next || !first) return s.planMissedNone;
  const leaves = first.from.actual ?? first.from.scheduled ?? next.start;
  const day = dayLabel(leaves, itinerary.start, first.from.tz);
  const later = Math.round((next.end.getTime() - itinerary.end.getTime()) / 60000);
  // The router may send the rider elsewhere to board: then say where, and how.
  const elsewhere = first.from.name && stationKey(first.from.name) !== stationKey(lookup.from.name);
  const access = next.legs.slice(0, next.legs.indexOf(first));
  const reach = access.reduce((sum, leg) => sum + leg.seconds, 0);
  const service = s.planMissedNext(
    first.line || first.mode,
    [day, clockAt(leaves, first.from.tz)].filter(Boolean).join(' '),
    first.from.track && platformText(first.from.track, first.from),
    later,
  );
  return [
    lookup.ask === s.planIfMissed ? s.planMissedLead(service) : service,
    elsewhere
      ? s.planMissedFrom(
          first.from.name,
          reach ? formatDuration(reach) : '',
          access.some((leg) => isBike(leg)),
        )
      : '',
    legs.length > 1 ? s.planMissedChanges(legs.length - 1) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Prefetch only the tightest change of the open journey. */
function syncMissedPreview(): void {
  const itinerary = openItinerary();
  const changes = itinerary ? journeyView(itinerary).interchanges : [];
  const change = tightestChange(changes);
  const earlierProblem =
    itinerary &&
    change &&
    journeyProblems(itinerary, changes).some((problem) =>
      problem.kind === 'cancelled'
        ? problem.legIndex <= change.departureIndex
        : problem.legIndex < change.departureIndex,
    );
  const lookup =
    itinerary && change && !tripView && !earlierProblem && itinerary.end.getTime() >= Date.now()
      ? lookupForChange(itinerary, change)
      : null;
  if (
    missedPreview &&
    (missedPreview.key !== lookup?.key || missedPreview.after !== lookup.after.getTime())
  ) {
    const { key, ac, update } = missedPreview;
    ac.abort();
    const entry = missed.get(key);
    if (entry?.status === 'loading' && entry.ac === ac) {
      missed.delete(key);
      update();
    }
    missedPreview = null;
  }
  if (itinerary && lookup && !missed.has(lookup.key)) askMissed(itinerary, lookup, true);
}

function askMissed(itinerary: Itinerary, lookup: MissedLookup, automatic = false): void {
  const state = host.state;
  const { key, from, gone } = lookup;
  if (!state.to || missed.get(key)?.status === 'loading') return;
  const asked = lookup.after.getTime();
  const after = new Date(missedDepartureFloor(itinerary, asked));
  const ac = new AbortController();
  asking.add(ac);
  missed.set(key, { status: 'loading', ac, after: asked });
  const update = () => {
    for (const block of mount?.querySelectorAll<HTMLElement>('.missed') ?? []) {
      if (block.dataset.missed !== key) continue;
      const hadFocus = block.contains(document.activeElement);
      fillMissed(block, openItinerary() ?? itinerary, lookup);
      // The button that had focus is gone; keep the keyboard where the answer is.
      if (hadFocus) focusMissed(block);
    }
  };
  if (automatic) missedPreview = { key, after: asked, ac, update };
  update();
  plan(
    {
      from: {
        name: from.name,
        lat: from.lat,
        lon: from.lon,
        stopId: from.stopId,
        area: '',
        kind: 'STOP',
      },
      to: state.to,
      time: after,
      arriveBy: false,
      modes: chosenModes(),
      bike: { maxRideSeconds: state.bikeMinutes * 60, carriage: state.carriage },
      exactTime: true,
    },
    AbortSignal.any([ac.signal, AbortSignal.timeout(REFRESH_LIMIT)]),
  )
    .then(async (r) => {
      if (ac.signal.aborted) return;
      const checked = new Set<Itinerary>();
      // DB may know that the best answer is cancelled or late, which makes
      // another one the best, and that has to be looked up in turn.
      for (;;) {
        const cutoff = new Date(missedDepartureFloor(itinerary, +after));
        const next = nextAfterMissed(r.itineraries, gone, cutoff);
        const answer: Missed = { status: 'done', next, after: asked };
        missed.set(key, answer);
        update();
        if (!next || checked.has(next) || checked.size === 3) return;
        checked.add(next);
        const changed = await applyLive([next]);
        // Other times since then have made it another question.
        if (ac.signal.aborted || missed.get(key) !== answer) return;
        if (changed) host.onDbLiveUsed();
      }
    })
    .catch((err) => {
      if (ac.signal.aborted) return;
      missed.set(key, { status: 'error', after: asked, message: failureText(err) });
      update();
    })
    .finally(() => {
      asking.delete(ac);
      if (missedPreview?.ac === ac) missedPreview = null;
    });
}

function focusMissed(block: HTMLElement): void {
  block.tabIndex = -1;
  (block.querySelector('button') ?? block).focus({ preventScroll: true });
}

function fareBadgeText(fare: FareDisplay): string {
  const s = t();
  const formatted = formatFareAmount(fare.amount, fare.currency);
  if (fare.kind === 'published') {
    return fare.partial ? s.planPricePartial(formatted) : formatted;
  }
  if (fare.card === 'bc100') return formatted;
  return s.planPriceEstBadge(formatted);
}

const journeyFares = new Map<string, BookingPrice>();
let journeyFareTimer: number | undefined;

function journeyFareKey(itinerary: Itinerary, legs: Leg[]): string {
  return JSON.stringify([
    journeyIdentity(itinerary),
    legs.map((leg) => leg.intermediateStops.map((call) => [call.stopId, call.scheduled])),
  ]);
}

function expireJourneyFares(): void {
  window.clearTimeout(journeyFareTimer);
  for (const [key, price] of journeyFares) {
    if (!freshBookingPrice(price)) journeyFares.delete(key);
  }
  const earliest = Math.min(
    ...[...journeyFares.values()].map(({ capturedAt }) => Date.parse(capturedAt)),
  );
  if (Number.isFinite(earliest)) {
    journeyFareTimer = window.setTimeout(
      () => {
        expireJourneyFares();
        if (mount?.isConnected) keepingPlace(redrawInPlace);
      },
      earliest + BOOKING_QUOTE_WINDOW - Date.now() + 1,
    );
  }
}

function rememberJourneyFare(key: string, prices: BookingPrice[]): void {
  const fare = prices.find((price) => price.coverage !== 'partial' && freshBookingPrice(price));
  if (!fare) return;
  journeyFares.delete(key);
  journeyFares.set(key, fare);
  if (journeyFares.size > 40) journeyFares.delete(journeyFares.keys().next().value!);
  expireJourneyFares();
  if (mount?.isConnected) keepingPlace(redrawInPlace);
}

function reliabilityPanel(
  reliability: JourneyReliability,
  meta: PunctualityFile,
  changes: readonly Interchange[],
  past: boolean,
): HTMLElement {
  const s = t();
  const box = el('section', 'itin-reliability');
  const firstLeg = reliability.legs[0];
  const dayLabel = firstLeg ? (s.planDayOfWeek[firstLeg.dayOfWeek] ?? '') : '';
  const todLabel = firstLeg ? s.planTimeOfDay[firstLeg.timeOfDay] : '';
  const contextText = [dayLabel, todLabel].filter(Boolean).join(', ');

  const head = el('div', 'punct-head');
  head.append(el('h3', '', s.planReliability));
  if (contextText) head.append(el('span', 'punct-window', contextText));
  box.appendChild(head);

  const { overall } = reliability;
  const moved = changes.some(retimed);
  const short = changes.some(shorterThanWalk);
  const range = moved || short ? null : overall.allTransfersCatchRange;
  if (moved || short) {
    box.appendChild(el('p', 'muted', short ? s.planCatchShort : s.planCatchRetimed));
  } else if (range) {
    const catchSummary = el('div', 'itin-rel-transfers');
    if (reliability.totalTransfers === 1) {
      catchSummary.textContent = s.planAllTransfersCatch(Math.round(range.upper * 100));
    } else {
      catchSummary.textContent = s.planAllTransfersRange(
        Math.floor(range.lower * 100 + 1e-8),
        Math.ceil(range.upper * 100 - 1e-8),
      );
    }
    box.appendChild(catchSummary);
    if (reliability.totalTransfers > 1) {
      box.appendChild(el('p', 'itin-rel-note muted', s.planCatchDependenceNote));
    }
  } else if (reliability.totalTransfers) {
    box.appendChild(
      el(
        'p',
        'muted',
        s.planCatchCoverage(reliability.scoredTransfers, reliability.totalTransfers),
      ),
    );
  }

  if (past) box.appendChild(el('p', 'muted', s.planReliabilityNotToday));
  if (overall.onTime !== null) {
    const headline = el('div', 'punct-headline');
    headline.append(
      el('span', 'punct-pct', `${Math.round(overall.onTime * 100)}%`),
      el('span', 'punct-unit', s.planReliabilityOnTime(meta.onTimeThresholdMin)),
    );
    box.appendChild(headline);
  } else if (overall.bands.length) {
    box.appendChild(el('p', 'muted', s.planScoredDepartureHistory));
  } else if (!reliability.totalTransfers) {
    box.appendChild(el('p', 'muted', s.planReliabilityUnavailable));
  }

  if (overall.bands.length) {
    const bar = el('div', 'punct-bands');
    bar.setAttribute('aria-hidden', 'true');
    const legend = el('div', 'punct-legend');
    for (const band of overall.bands) {
      const seg = el('span', `punct-band punct-band-${band.key}`);
      seg.style.width = `${band.share * 100}%`;
      bar.appendChild(seg);
      const item = el('div', 'punct-legend-item');
      const share = band.share < 0.0005 ? '<0.1%' : `${(band.share * 100).toFixed(1)}%`;
      item.append(
        el('span', `punct-swatch punct-band-${band.key}`),
        el('span', '', s.band[band.key]),
        el('span', 'punct-value', share),
      );
      legend.appendChild(item);
    }
    box.append(bar, legend);
  }

  if (overall.median !== null && overall.p90 !== null) {
    const facts = el('dl', 'detail-meta punct-facts');
    facts.append(
      el('dt', '', s.planTypicalDepartureDelay),
      el('dd', '', `${formatMinutes(overall.median, meta.bucketEdges)} min`),
    );
    const [prefix, share, action, delay] = s.planDepartureDelay(
      overall.p90,
      overall.p90 >= meta.bucketEdges[meta.bucketEdges.length - 1],
    );
    const risk = el('p', 'itin-rel-delay');
    risk.append(prefix, el('strong', '', share), action, el('strong', '', delay));
    box.append(facts, risk, el('p', 'itin-rel-note muted', s.planDelayExclusions));
  }

  for (const note of reliabilityNotes(reliability)) {
    box.appendChild(el('p', 'itin-rel-note muted', note));
  }

  return box;
}

/** Footnotes for the expanded journey reliability panel. */
export function reliabilityNotes(reliability: JourneyReliability): string[] {
  const s = t();
  const out: string[] = [];
  const metaNotes: string[] = [];
  if (reliability.scoredLegs < reliability.totalTransitLegs) {
    metaNotes.push(s.planReliabilityPartial(reliability.scoredLegs, reliability.totalTransitLegs));
  }
  if (reliability.legs.some((l) => l.scored && l.temporalSource === 'adjusted')) {
    metaNotes.push(s.planReliabilityAdjustedNote);
  }
  if (metaNotes.length) {
    out.push(metaNotes.join(', '));
  }
  if (reliability.transfers.some((change) => (change.catchProbability ?? 0) > 0)) {
    out.push(s.planCatchHistoryNote);
  }
  const corridorLegs = reliability.legs.filter((l) => l.scored && l.matchSource === 'corridor');
  if (corridorLegs.length) {
    const combined = corridorLegs.some((l) => l.matchedLineIds.length > 1);
    out.push(s.planReliabilityCorridorNote(combined));
  }
  return out;
}

function itineraryRow(
  itinerary: Itinerary,
  index: number,
  streetDetail?: HTMLElement,
): HTMLElement {
  const s = t();
  const open = expanded === index;
  const selected = host.state.selected === index;
  const wrap = el('div', `itin-wrap${open ? ' open' : ''}${selected ? ' selected' : ''}`);

  const row = el('button', itinerary.direct ? 'itin itin-direct' : 'itin');
  row.type = 'button';
  row.dataset.itinerary = String(index);
  row.setAttribute('aria-expanded', String(open));
  if (selected) row.setAttribute('aria-current', 'true');
  if (open && streetDetail) row.setAttribute('aria-controls', streetDetail.id);

  const head = el('div', 'itin-head');
  const timing = journeyTiming(itinerary);
  const onMap = selected ? el('span', 'itin-on-map', s.planOnMap) : null;
  if (itinerary.direct) {
    const bike = itinerary.legs.some(isBike);
    const bikeSummary = itinerary.legs.find((leg) => leg.bikeSummary)?.bikeSummary;
    const presetSuffix =
      bike && bikeSummary && bikeSummary.options.preset !== 'commute'
        ? ` · ${s.planBikePresets[bikeSummary.options.preset]}`
        : '';
    head.append(
      icon(bike ? 'bike' : 'walk', 16),
      el('span', '', bike ? `${s.planBikeLeg}${presetSuffix}` : s.planWalk),
    );
  } else {
    const from = itinerary.legs[0]?.from;
    const to = itinerary.legs[itinerary.legs.length - 1]?.to;
    // Count days from the struck planned time, so a delay past midnight does not move them.
    const struck = timing?.from.state === 'late' || timing?.from.state === 'early';
    const start = (struck && timing?.from.planned) || itinerary.start;
    const day = dayLabel(start, result?.queryTime ?? start, from?.tz ?? null);
    if (day || onMap) {
      const top = el('span', 'itin-top');
      if (day) top.append(el('span', 'itin-day', day));
      if (onMap) top.append(onMap);
      head.append(top);
    }
    // A broken journey ends by the timetable, so its day is counted from that too.
    const over = daysAfter(start, timing?.to.time ?? itinerary.end, to?.tz ?? null);
    const span = el('span', 'itin-span');
    span.append(
      timing ? rowTime(timing.from, from?.tz ?? null) : clockAt(itinerary.start, from?.tz ?? null),
      ' → ',
      timing ? rowTime(timing.to, to?.tz ?? null) : clockAt(itinerary.end, to?.tz ?? null),
      over ? ` +${over}` : '',
    );
    head.append(span);
  }
  const dTicket = isDeutschlandTicketEligible(itinerary);
  const fareDisplay = resolveItineraryFare(itinerary, bahnCard);
  // A broken journey's two ends are no longer one trip, so it has no length.
  const duration = timing?.broken ? '' : formatDuration(itinerary.seconds);
  const end = el('span', 'itin-end');
  end.append(el('span', 'itin-dur', duration));
  const chevron = icon('chevron-down', 16);
  chevron.classList.add('itin-chevron');
  end.appendChild(chevron);
  head.appendChild(end);
  row.appendChild(head);
  const directBikeSummary = itinerary.direct
    ? itinerary.legs.find((leg) => leg.bikeSummary)?.bikeSummary
    : undefined;
  if (itinerary.direct && (directBikeSummary || host.state.time || replayTime || onMap)) {
    const meta = el('span', 'itin-direct-meta');
    if (directBikeSummary) {
      const dist = formatDistance(directBikeSummary.distanceM);
      const parts = [dist, s.planBikeAscentShort(directBikeSummary.ascentM)].filter(Boolean);
      meta.append(el('span', 'itin-bike-sub', parts.join(' · ')));
    } else if (host.state.time || replayTime) {
      const arrive = host.state.arriveBy;
      const at = arrive ? itinerary.end : itinerary.start;
      const tz = (arrive ? itinerary.legs.at(-1)?.to.tz : itinerary.legs[0]?.from.tz) ?? null;
      const day = dayLabel(at, result?.queryTime ?? at, tz);
      const time = (arrive ? s.planStreetArrive : s.planStreetDepart)(clockAt(at, tz));
      meta.append(el('span', '', [day, time].filter(Boolean).join(', ')));
    }
    if (onMap) meta.append(onMap);
    row.append(meta);
  }
  const state = itinerary.direct ? null : changesState(journeyView(itinerary).interchanges);
  const estimate = rowEstimate(itinerary, state?.kind === 'gone');
  const running = (timing && rowStatus(timing)) ?? (estimate && el('div', 'itin-running'));
  if (running && estimate) running.appendChild(estimate);
  if (running) row.appendChild(running);
  if (!itinerary.direct) row.appendChild(modeStrip(itinerary));

  // How often it runs on time says nothing of a day it does not run.
  const cancelled = itinerary.legs.some(
    (leg) => leg.cancelled || leg.from.cancelled || leg.to.cancelled,
  );
  const railLegs = bookingRailLegs(itinerary);
  const fareKey =
    railLegs.length && state?.kind !== 'gone' ? journeyFareKey(itinerary, railLegs) : null;
  const lookedUpFare = fareKey ? journeyFares.get(fareKey) : undefined;
  // DB quotes use a fixed, undiscounted profile. Keep the rider's fare if it uses another profile.
  const exactFare =
    bahnCard === 'none' &&
    fareDisplay?.kind !== 'published' &&
    lookedUpFare &&
    freshBookingPrice(lookedUpFare)
      ? lookedUpFare
      : null;
  const listedFare = exactFare?.coverage === 'list';
  const quotedAmount = exactFare ? formatFareAmount(exactFare.cents / 100, 'EUR') : '';
  const now = Date.now();
  const pending = !cancelled && itinerary.legs.some((leg) => pendingDeparture(leg, now));
  const reliability = cancelled || pending ? null : reliabilityOf(itinerary);
  if (!itinerary.direct) {
    const tags: HTMLElement[] = [];
    if (exactFare) {
      const badge = el(
        'span',
        'itin-fare',
        listedFare ? s.planPriceFrom(quotedAmount) : quotedAmount,
      );
      if (exactFare.product) badge.title = exactFare.product;
      tags.push(badge);
    } else if (fareDisplay) {
      const badge = el(
        'span',
        `itin-fare${fareDisplay.kind === 'estimated' ? ' is-estimated' : ''}`,
        fareBadgeText(fareDisplay),
      );
      if (fareDisplay.kind === 'estimated') {
        const cardShort = s.planBahnCardShort[fareDisplay.card];
        badge.title = cardShort
          ? `${s.planPriceEst(formatFareAmount(fareDisplay.amount, fareDisplay.currency), cardShort)} — ${s.planPriceEstNote}`
          : s.planPriceEstNote;
      }
      tags.push(badge);
    }
    if (dTicket) tags.push(el('span', 'itin-fare is-dticket', s.planDTicketBadge));
    const foot = el('div', 'itin-foot');
    const broken = state?.kind === 'gone' || state?.kind === 'short';
    foot.appendChild(
      el('span', `itin-transfers${broken ? ' is-bad' : ''}`, changesText(itinerary)),
    );
    const verdict = reliability
      ? rowVerdict(reliability, journeyView(itinerary).interchanges)
      : null;
    if (verdict) {
      const past = itinerary.legs.some(offTimetable);
      tags.unshift(
        el('span', `itin-verdict is-${past ? 'past' : verdict.tone}`, verdictText(verdict, past)),
      );
    }
    if (cancelled) tags.unshift(el('span', 'itin-verdict is-poor', s.planTrainCancelled));
    else if (pending) tags.unshift(el('span', 'itin-verdict is-fair', s.departureUnconfirmed));
    else if (itinerary.legs.some((leg) => onLeg(leg).some((d) => d.severe)))
      tags.unshift(el('span', 'itin-verdict is-fair', s.planDisruptionTag));
    if (tags.length) {
      const side = el('span', 'itin-side');
      side.append(...tags);
      foot.appendChild(side);
    }
    row.appendChild(foot);
  }

  row.onclick = () => {
    if (expanded === index) {
      expanded = null;
      host.state.selected = null;
    } else {
      expanded = index;
      host.state.selected = index;
    }
    syncSharedJourney();
    // Opening the journey already on the map must not move the map again.
    if (!(selected && expanded === index)) showSelected();
    host.persist();
    redraw();
  };
  // Pointing or tabbing to a row draws its route; a touch only selects.
  row.onpointerenter = (event) => {
    if (event.pointerType === 'mouse') host.onHover(itinerary);
  };
  row.onpointerleave = () => host.onHover(null);
  row.onfocus = () => {
    if (row.matches(':focus-visible')) host.onHover(itinerary);
  };
  row.onblur = () => host.onHover(null);
  wrap.appendChild(row);

  if (open) {
    const detail = streetDetail ?? wrap;
    const view = journeyView(itinerary);
    const ticket = bookingLink(itinerary);

    if (host.state.from && host.state.to && result) {
      const actions = el('div', 'itin-actions');
      const id = savedJourneyId(journeyIdentity(itinerary), host.state.from, host.state.to);
      const bookmarked = isJourneySaved(savedJourneys, id);
      const saveBtn = el('button', `itin-save${bookmarked ? ' is-saved' : ''}`);
      saveBtn.type = 'button';
      saveBtn.dataset.itinerary = String(index);
      saveBtn.setAttribute('aria-pressed', String(bookmarked));
      saveBtn.append(
        icon(bookmarked ? 'bookmark-filled' : 'bookmark', 16),
        el('span', '', bookmarked ? s.planSavedJourney : s.planSaveJourney),
      );
      saveBtn.onclick = () => {
        if (isJourneySaved(savedJourneys, id)) {
          savedJourneys = removeSavedJourney(savedJourneys, id);
        } else {
          const entry = buildSavedJourney(itinerary, host.state, result!.queryTime, resultCursor);
          if (entry) savedJourneys = upsertSavedJourney(savedJourneys, entry);
        }
        saveSavedJourneys(savedJourneys);
        redraw();
      };
      actions.append(ageNote(itinerary), saveBtn);
      detail.appendChild(actions);
    }

    const problems = journeyProblems(itinerary, view.interchanges);
    // The banner carries the way out of the first problem, so its card need not.
    const alertLookup = problems.length ? lookupForProblem(itinerary, problems[0]) : null;
    if (problems.length) detail.appendChild(journeyAlert(itinerary, problems, alertLookup));
    const nowBox = el('div', 'journey-now');
    nowBox.hidden = true;
    detail.appendChild(nowBox);

    if (directBikeSummary) {
      detail.appendChild(renderBikeRouteSummaryDetail(directBikeSummary));
    }

    const list = el('ul', 'leg-list');
    const legRelByIndex = new Map(reliability?.legs.map((l) => [l.legIndex, l]) ?? []);
    const transferRelByNum = new Map(reliability?.transfers.map((tr) => [tr.number, tr]) ?? []);
    const transferWalks = new Set(
      view.interchanges
        .flatMap((c) => c.connectionIndices)
        .filter((i) => view.legs[i]?.leg.mode === 'WALK'),
    );
    for (const leg of view.legs) {
      if (transferWalks.has(leg.index)) continue;
      list.appendChild(
        legDetail(
          leg,
          leg.index < itinerary.legs.length - 1,
          !leg.leg.transit && !!itinerary.legs[leg.index - 1]?.transit,
          foldKey(itinerary, `stops:${leg.index}`),
          legRelByIndex.get(leg.index),
        ),
      );
      const change = view.interchanges.find((c) => c.arrivalIndex === leg.index);
      if (change) {
        const lookup = lookupForChange(itinerary, change);
        list.appendChild(
          interchangeDetail(
            itinerary,
            change,
            lookup?.key === alertLookup?.key ? null : lookup,
            transferRelByNum.get(change.number),
          ),
        );
      }
    }
    // The arrival has no leg of its own, and a journey that does not say when
    // it ends is not an itinerary.
    const last = itinerary.legs[itinerary.legs.length - 1];
    if (last) {
      const end = el('li', 'leg leg-end');
      // A walk from the last stop runs as late as the service before it.
      const service = [...itinerary.legs].reverse().find((l) => l.transit);
      // But no feed confirms a walk, so its end is never called on time.
      const live =
        !!service?.realTime &&
        !service.cancelled &&
        (last.transit || stopTiming(last.to, true).state !== 'onTime');
      const name = resolvePlaceName(last.to.name, host.state.to?.name);
      const body = el('div', 'leg-body');
      const estimate = currentEstimate(last, 'to', new Date());
      body.appendChild(stopLine(name, last.to, live, last.transit ? last : null, estimate));
      end.append(timeCell(last.to, live), el('span', 'leg-mark leg-mark-end'), body);
      list.appendChild(end);
    }
    detail.appendChild(list);
    const estimates = estimateNotes(itinerary);
    if (estimates) detail.appendChild(estimates);
    if (!itinerary.direct) {
      const instructions = el('details', 'journey-instructions');
      keepFold(instructions, foldKey(itinerary, 'colours'));
      const summary = el('summary', '', s.planRouteInstructions);
      summary.dataset.keep = 'colours';
      instructions.append(summary, el('p', 'journey-colour-note', s.planJourneyColours));
      detail.appendChild(instructions);
    }
    if (reliability && punctualityData) {
      const past = itinerary.legs.some(offTimetable);
      detail.appendChild(reliabilityPanel(reliability, punctualityData, view.interchanges, past));
    } else if (!itinerary.direct && !cancelled) {
      detail.appendChild(
        el(
          'p',
          'itin-evidence',
          `${s.planReliability}: ${punctualityPending ? s.loadingPunctuality : s.planReliabilityUnavailable}`,
        ),
      );
    }

    if (
      !itinerary.direct &&
      (ticket || fareDisplay || exactFare || itinerary.legs.some((leg) => leg.mode === 'COACH'))
    ) {
      const bar = el('div', 'itin-ticket');
      const costWrap = el('div', 'itin-ticket-info');
      let costText: string;
      if (exactFare) {
        costText = listedFare ? s.planLongerTicketListPrice(quotedAmount) : quotedAmount;
      } else if (fareDisplay?.kind === 'published') {
        const formatted = formatFareAmount(fareDisplay.amount, fareDisplay.currency);
        costText = fareDisplay.partial ? s.planPricePartial(formatted) : s.planPriceFrom(formatted);
      } else if (fareDisplay?.kind === 'estimated') {
        const cardLabel =
          fareDisplay.card !== 'none' ? s.planBahnCardOptions[fareDisplay.card] : '';
        costText =
          fareDisplay.card === 'bc100'
            ? s.planPriceEstFree(cardLabel)
            : s.planPriceEst(formatFareAmount(fareDisplay.amount, fareDisplay.currency), cardLabel);
      } else if (dTicket) {
        costText = s.planDTicketNote;
      } else {
        costText =
          ticket?.provider === 'flix'
            ? s.planPriceCheckFlix
            : ticket
              ? s.planPriceCheck
              : s.planPriceCheckOperator;
      }
      costWrap.appendChild(el('span', 'itin-ticket-cost', costText));
      if (dTicket && (fareDisplay || exactFare)) {
        costWrap.appendChild(el('span', 'itin-ticket-sub', s.planDTicketAlso));
      }
      if (exactFare?.product) {
        costWrap.appendChild(el('span', 'itin-ticket-sub', exactFare.product));
      } else if (!exactFare && fareDisplay?.kind === 'estimated') {
        costWrap.appendChild(el('span', 'itin-ticket-sub', s.planPriceEstNote));
      }
      bar.appendChild(costWrap);
      if (ticket) {
        const a = document.createElement('a');
        a.className = 'itin-ticket-link';
        a.dataset.keep = 'ticket';
        a.href = ticket.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = ticket.provider === 'flix' ? s.planBuyTicketFlix : s.planBuyTicketBahn;
        a.append(icon('arrow-up-right', 16));
        bar.appendChild(a);
      }
      detail.appendChild(bar);
      if (ticket?.provider === 'bahn' && fareKey) {
        detail.appendChild(ticketComparison(itinerary, railLegs, fareKey));
      }
    }

    if (
      !itinerary.direct &&
      !fareDisplay &&
      !dTicket &&
      !ticket &&
      !itinerary.legs.some((leg) => leg.mode === 'COACH')
    )
      detail.appendChild(el('p', 'itin-evidence', `${s.planFare}: ${s.planPriceCheckOperator}`));
  }

  return wrap;
}

let ticketSearch: {
  key: string;
  started: number;
  controller: AbortController;
  pending: Promise<BookingComparison>;
  result?: BookingComparison;
} | null = null;
let ticketExpiryTimer: number | undefined;

function cancelClosedTicketComparison(results: HTMLElement): void {
  if (results.querySelector('.itin-ticket-options')) return;
  window.clearTimeout(ticketExpiryTimer);
  if (ticketSearch && !ticketSearch.result) {
    ticketSearch.controller.abort();
    ticketSearch = null;
  }
}

function ticketComparison(itinerary: Itinerary, legs: Leg[], fareKey: string): HTMLElement {
  const s = t();
  const splits = findBookingSplits(itinerary);
  const key = JSON.stringify([
    journeyIdentity(itinerary),
    legs.map((leg) =>
      leg.intermediateStops.map((call) => [
        call.stopId,
        call.scheduled,
        call.plannedArrival,
        call.plannedDeparture,
      ]),
    ),
    splits.map(({ halves }) => halves.map(({ url }) => url)),
  ]);
  const section = el('div', 'itin-ticket-options');
  const status = el('span', 'itin-ticket-result');
  status.setAttribute('role', 'status');
  const details = el('details', 'itin-ticket-details');
  const summary = el('summary', 'itin-ticket-summary');
  const summaryCopy = el('span', 'itin-ticket-summary-copy');
  const summaryWarning = el('span');
  summaryCopy.append(
    el('span', 'itin-ticket-label', s.planFareComparisonDetails),
    status,
    summaryWarning,
  );
  summary.append(icon('ticket', 16), summaryCopy, icon('chevron-down', 14));
  summary.dataset.keep = 'fare-details';
  const content = el('div', 'itin-ticket-options-body');
  details.append(summary, content);
  keepFold(details, foldKey(itinerary, 'fare-details'));
  const retryNote = el('p', 'itin-ticket-sub', s.planFareComparisonIncomplete);
  retryNote.hidden = true;
  const retryButton = el('button', 'plan-chip itin-ticket-retry', s.planFareComparisonRetry);
  retryButton.type = 'button';
  retryButton.hidden = true;
  retryButton.prepend(icon('refresh', 14));
  retryButton.onclick = () => {
    summary.focus({ preventScroll: true });
    search(true);
  };
  section.append(details);

  const price = (cents: number) => formatFareAmount(cents / 100, 'EUR');
  const priceText = (offer: BookingPrice) => {
    if (offer.coverage === 'partial') return s.planPricePartial(price(offer.cents));
    if (offer.coverage === 'list') return s.planLongerTicketListPrice(price(offer.cents));
    return `${price(offer.cents)} (${offer.product})`;
  };
  const timeText = (offer: BookingPrice) =>
    s.planLongerTicketChecked(clockAt(new Date(offer.capturedAt), 'Europe/Berlin'));
  const link = (url: string, label: string, key: string) => {
    const a = el('a', 'itin-ticket-link', label);
    a.href = url;
    a.dataset.keep = key;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.append(icon('arrow-up-right', 14));
    return a;
  };
  const note = (text: string) => el('p', 'itin-ticket-sub', text);
  const line = (label: HTMLElement, amount?: string) => {
    const row = el('div', 'itin-ticket-fare-row');
    row.append(label);
    if (amount) row.append(el('span', 'itin-ticket-quote', amount));
    return row;
  };
  const group = (name: string, key: string, glyph: 'route' | 'train' | 'ticket') => {
    const fold = el('details', 'itin-ticket-group');
    const toggle = el('summary', 'itin-ticket-summary');
    toggle.dataset.keep = `fare-${key}`;
    toggle.append(icon(glyph, 14), el('span', 'itin-ticket-label', name), icon('chevron-down', 14));
    fold.append(toggle);
    keepFold(fold, foldKey(itinerary, `fare-${key}`));
    return fold;
  };
  const options = el('div', 'itin-ticket-alternatives');
  let checking = false;
  const first = legs[0].from;
  const last = legs[legs.length - 1].to;
  const exact = dbBookingSearch(first, last, first.scheduled!);
  const trains = legs.map((leg) => {
    const name =
      leg.trainNumber && !leg.line.includes(leg.trainNumber)
        ? `${leg.line} ${leg.trainNumber}`
        : leg.line;
    return `${clockAt(leg.from.scheduled!, leg.from.tz)} ${name || leg.operator} from ${leg.from.name}`;
  });
  function render(comparison: BookingComparison) {
    const baselines = comparison.exact.filter(freshBookingPrice);
    const leads = fareLeads(comparison);
    const lead = leads[0];
    const nonPartial = (offers: BookingPrice[]) =>
      offers.some((offer) => offer.coverage !== 'partial');
    const comparable = (offer: { coverage: BookingPrice['coverage'] }) =>
      offer.coverage !== 'partial' && baselines.some((exact) => exact.coverage === offer.coverage);

    const longer = comparison.longer.map(({ option, prices }, i) => {
      const offers = prices.filter(freshBookingPrice);
      const lead = leads.find(({ kind, index }) => kind === 'longer' && index === i);
      const offer =
        (lead?.kind === 'longer' ? lead.price : undefined) ??
        offers.find((offer) => offer.omission !== 'prohibited') ??
        offers[0];
      return { option, offer, comparable: offers.some(comparable) };
    });
    const splits = comparison.splits.map(({ split, prices }, i) => {
      const offers = splitPrices(prices);
      const lead = leads.find(({ kind, index }) => kind === 'split' && index === i);
      const offer = lead?.kind === 'split' ? lead.price : offers[0];
      return { split, offer, prices, comparable: offers.some(comparable) };
    });
    const anyPrices =
      nonPartial(baselines) ||
      longer.some(({ offer }) => offer && offer.coverage !== 'partial') ||
      splits.some(({ offer }) => offer);
    const incomplete =
      comparison.incomplete ||
      (!!bookingQuoteEndpoint &&
        (!nonPartial(baselines) ||
          longer.some((row) => !row.comparable) ||
          splits.some((row) => !row.comparable)));

    const baseline =
      baselines.find((offer) => offer.coverage === lead?.price.coverage) ?? baselines[0];
    const quotes = [
      ...baselines,
      ...comparison.longer.flatMap(({ prices }) => prices),
      ...comparison.splits.flatMap(({ prices }) => prices.flat()),
    ].filter(freshBookingPrice);
    const checkedTimes = new Set(quotes.map(timeText));
    const checkedTogether = checkedTimes.size === 1;
    const warn = (message: string) => {
      const warning = el('span', 'itin-ticket-warning itin-ticket-sub');
      warning.append(icon('alert-triangle', 13), message);
      return warning;
    };
    const checkingText = bookingQuoteEndpoint
      ? s.planFareComparisonLoading
      : s.planFareComparisonTimetable;

    if (checking) {
      status.textContent = checkingText;
    } else if (lead) {
      const option = lead.kind === 'longer' ? longer[lead.index].option : null;
      const strategy = option
        ? option.fromId === first.stopId
          ? s.planFareComparisonLongerTo(option.to)
          : s.planFareComparisonLongerFrom(option.from)
        : s.planFareComparisonSplitAt(splits[lead.index].split.station);
      const amount = price(lead.price.cents);
      const value = lead.price.coverage === 'list' ? s.planLongerTicketListPrice(amount) : amount;
      const leadText = el('span', 'itin-ticket-lead');
      leadText.append(el('span', '', strategy), ' ', el('strong', '', value));
      status.replaceChildren(leadText);
      if (baseline) {
        const reference = s.planFareComparisonBaseline(
          baseline.coverage === 'list' ? price(baseline.cents) : priceText(baseline),
          baseline.coverage === 'list',
        );
        const qualification = lead.verified
          ? ` ${s.planFareComparisonSaving(price(lead.difference))}.`
          : '';
        status.append(el('span', 'itin-ticket-sub', reference + qualification));
      }
      if (bahnCard !== 'none')
        status.append(el('span', 'itin-ticket-sub', s.planFareComparisonBahnCard));
    } else {
      status.textContent = !bookingQuoteEndpoint
        ? s.planLongerTicketQuotesUnavailable
        : !anyPrices
          ? s.planFareComparisonNoPrices
          : incomplete
            ? s.planFareComparisonIncomplete
            : longer.length || splits.length
              ? s.planFareComparisonNoCheaper
              : s.planFareComparisonNoOptions;
    }
    summaryWarning.replaceChildren();
    if (lead?.kind === 'split' && splits[lead.index].split.transfer) {
      summaryWarning.append(warn(s.planFareComparisonTransfer));
    } else if (lead?.kind === 'longer' && lead.price.omission === 'unknown') {
      summaryWarning.append(warn(s.planLongerTicketOmission.unknown));
    }
    retryButton.hidden = checking || !incomplete;
    retryNote.hidden = checking || !incomplete || !lead;

    const longerRows = longer.map(({ option, offer }, i) => {
      const row = el('li');
      const label = `${option.from} → ${option.to}`;
      const title =
        offer?.omission === 'prohibited'
          ? el('strong', '', label)
          : link(option.url, label, `fare-longer-${i}`);
      row.append(line(title, offer ? priceText(offer) : undefined));
      if (option.extra)
        row.append(note(s.planLongerTicketVia(option.extra.train, option.extra.via)));
      if (offer) {
        if (!checkedTogether) row.append(note(timeText(offer)));
        if (offer.omission !== 'unknown') {
          row.append(note(s.planLongerTicketOmission[offer.omission]));
        }
      } else if (bookingQuoteEndpoint) {
        row.append(note(s.planLongerTicketNoMatch));
      }
      return row;
    });
    const splitRows = splits.map(({ split, offer, prices }, i) => {
      const row = el('li');
      const title = el('strong', '', s.planFareComparisonSplitAt(split.station));
      const total = offer
        ? offer.coverage === 'list'
          ? s.planLongerTicketListPrice(price(offer.cents))
          : price(offer.cents)
        : undefined;
      const featured = lead?.kind === 'split' && lead.index === i;
      if (!featured) row.append(line(title, total));
      for (const [side, half] of split.halves.entries()) {
        const from = half.legs[0].from;
        const to = half.legs[half.legs.length - 1].to;
        const label = `${clockAt(from.scheduled!, from.tz)} ${from.name} → ${to.name}`;
        const halfPrice = offer?.halves[side] ?? prices[side].find(freshBookingPrice);
        const amount =
          halfPrice?.coverage === 'list'
            ? s.planPriceFrom(price(halfPrice.cents))
            : halfPrice
              ? priceText(halfPrice)
              : bookingQuoteEndpoint
                ? s.planLongerTicketNoMatch
                : undefined;
        row.append(line(link(half.url, label, `fare-split-${i}-${side}`), amount));
        if (halfPrice && !checkedTogether) row.append(note(timeText(halfPrice)));
      }
      if (split.transfer && !featured) {
        row.append(warn(s.planFareComparisonTransfer));
      }
      return row;
    });
    const list = (items: HTMLLIElement[]) => {
      const ul = el('ul', 'itin-ticket-options-list');
      ul.append(...items);
      return ul;
    };

    options.replaceChildren();
    if (lead) {
      const rows = lead.kind === 'longer' ? longerRows : splitRows;
      options.append(list(rows.splice(lead.index, 1)));
    }
    if (exact) {
      options.append(
        line(
          link(exact.url, s.planFareComparisonExact, 'fare-exact'),
          baseline ? priceText(baseline) : undefined,
        ),
      );
    }
    if (longerRows.length) {
      const fold = group(s.planFareComparisonLongerHeading, 'longer', 'train');
      fold.append(list(longerRows));
      if (
        longer.some(
          ({ offer }, i) =>
            (lead?.kind !== 'longer' || lead.index !== i) &&
            (!offer || offer.omission === 'unknown'),
        )
      )
        fold.append(warn(s.planLongerTicketOmission.unknown));
      options.append(fold);
    }
    if (splitRows.length) {
      const fold = group(s.planFareComparisonSplitHeading, 'splits', 'route');
      fold.append(list(splitRows));
      options.append(fold);
    }
    const notes = group(s.planFareComparisonNotes, 'notes', 'ticket');
    notes.append(
      note(s.planLongerTicketRide(trains.join(', '))),
      note(s.planFareComparisonProfile),
    );
    for (const coverage of ['full', 'list', 'partial'] as const) {
      if (coverage === baseline?.coverage) continue;
      const alternativeBaseline = baselines.find((offer) => offer.coverage === coverage);
      if (alternativeBaseline) {
        notes.append(
          note(
            s.planFareComparisonBaseline(
              coverage === 'list'
                ? price(alternativeBaseline.cents)
                : priceText(alternativeBaseline),
              coverage === 'list',
            ),
          ),
        );
      }
    }
    if (quotes.some((offer) => offer.coverage === 'list')) {
      notes.append(note(s.planFareComparisonListNote));
    }
    if (checkedTogether) notes.append(note([...checkedTimes][0]));
    if (baseline && !checkedTogether) notes.append(note(timeText(baseline)));
    options.append(notes);

    if (section.isConnected && bookingQuoteEndpoint) {
      window.clearTimeout(ticketExpiryTimer);
      const expiresAt = Math.min(...quotes.map((offer) => Date.parse(offer.capturedAt)));
      if (Number.isFinite(expiresAt)) {
        ticketExpiryTimer = window.setTimeout(
          () => {
            if (section.isConnected) render(comparison);
          },
          expiresAt + BOOKING_QUOTE_WINDOW - Date.now() + 1,
        );
      }
    }
  }

  function search(retry = false) {
    if (retry || ticketSearch?.key !== key || Date.now() - ticketSearch.started > 300_000) {
      ticketSearch?.controller.abort();
      const controller = new AbortController();
      const current = {
        key,
        started: Date.now(),
        controller,
        pending: compareBookingPrices(itinerary, splits, controller.signal, (prices) =>
          rememberJourneyFare(fareKey, prices),
        ),
        result: undefined as BookingComparison | undefined,
      };
      ticketSearch = current;
      void current.pending.then((comparison) => {
        current.result = comparison;
      });
    }
    const current = ticketSearch;
    if (current.result) {
      checking = false;
      render(current.result);
      return;
    }
    checking = true;
    status.textContent = bookingQuoteEndpoint
      ? s.planFareComparisonLoading
      : s.planFareComparisonTimetable;
    retryButton.hidden = true;
    retryNote.hidden = true;
    void current.pending.then((comparison) => {
      if (current === ticketSearch && section.isConnected) {
        checking = false;
        render(comparison);
      }
    });
  }

  content.append(options, retryNote, retryButton);
  if (!bookingQuoteEndpoint) {
    render({
      exact: [],
      longer: [],
      splits: splits.map((split) => ({ split, prices: [[], []], failed: false })),
      incomplete: false,
    });
    const saveFold = details.ontoggle;
    details.ontoggle = (event) => {
      saveFold?.call(details, event);
      if (section.isConnected && details.open) search();
    };
  }
  // Start after the open detail is attached. Redraws reuse the same scheduled ride search.
  queueMicrotask(() => {
    if (section.isConnected && (bookingQuoteEndpoint || details.open)) search();
  });
  return section;
}

function openTripStops(index: number, opener: string): void {
  const itinerary = openItinerary();
  if (!itinerary?.legs[index]?.transit) return;
  tripView = {
    index,
    opener,
    scrollTop: plannerScroller()?.scrollTop ?? 0,
    previousFocus: focusedPart,
    openDetails: unkeyedResultDetails().map((details) => details.open),
    request: null,
    stops: new Map(),
  };
  showTripLeg(tripView, itinerary, index);
  const back = findKept('trip-back');
  back?.focus({ preventScroll: true });
  back?.scrollIntoView({ block: 'start' });
}

function showTripLeg(view: TripView, itinerary: Itinerary, index: number): void {
  view.request?.abort();
  view.request = null;
  view.index = index;
  focusedPart = { kind: 'leg', index };
  host.onFocus(focusedPart);
  const leg = itinerary.legs[index];
  if (!leg.tripId) view.stops.set(index, null);
  if (!view.stops.has(index)) {
    const request = new AbortController();
    view.request = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(REFRESH_LIMIT)]);
    const done = (stops: TripStops | null) => {
      if (tripView !== view || view.request !== request || request.signal.aborted) return;
      view.request = null;
      view.stops.set(index, stops);
      keepingPlace(redrawInPlace);
    };
    void fetchTripStops(leg, signal).then(done, () => done(null));
  }
  redrawInPlace();
}

function tripStopList(
  places: (LegPlace & { realTime?: boolean })[],
  live?: boolean,
  roles?: [string, string],
): HTMLOListElement {
  const list = el('ol', 'leg-stop-list plan-trip-stop-list');
  places.forEach((place, index) => {
    const role = roles && (index === 0 ? roles[0] : index === places.length - 1 ? roles[1] : '');
    const skipped = place.cancelled;
    const row = el('li', skipped ? 'is-cancelled' : '');
    const name = el('div', 'leg-stop-name');
    name.append(el(role ? 'strong' : 'span', '', placeName(place.name)));
    if (role) name.append(el('div', 'leg-sub', role));
    if (skipped) name.append(el('span', 'flag flag-bad', t().planCancelled));
    const platform = role && !skipped ? platformPill(place) : null;
    if (platform) name.append(platform);
    const marker = el('span', role ? 'plan-trip-stop-marker is-endpoint' : 'plan-trip-stop-marker');
    marker.setAttribute('aria-hidden', 'true');
    row.append(timeCell(place, (live ?? place.realTime ?? false) && !skipped), marker, name);
    list.append(row);
  });
  return list;
}

function tripStopFold(places: TripStop[], label: string, key: string): HTMLElement {
  const fold = el('details', 'leg-stops');
  keepFold(fold, key);
  const summary = el('summary', '', `${label} (${places.length})`);
  summary.dataset.keep = key;
  const chevron = icon('chevron-down', 16);
  chevron.classList.add('plan-disclosure-chevron');
  summary.append(chevron);
  fold.append(summary, tripStopList(places));
  return fold;
}

function buildTripStops(itinerary: Itinerary, view: TripView): HTMLElement {
  const s = t();
  const panel = el('section', 'plan-trip-stops');
  const journey = journeyView(itinerary);
  const legs = journey.legs.filter(({ leg }) => leg.transit);
  const active = journey.legs[view.index];
  const { leg, colour, textColour } = active;
  panel.style.setProperty('--trip-colour', colour);
  const back = el('button', 'button plan-trip-back');
  back.type = 'button';
  back.dataset.keep = 'trip-back';
  back.append(icon('chevron-left', 16), s.planBackToConnection);
  back.onclick = () => {
    clearTripView();
    focusedPart = view.previousFocus;
    host.onFocus(focusedPart);
    redrawInPlace();
    unkeyedResultDetails().forEach(
      (details, index) => (details.open = view.openDetails[index] ?? false),
    );
    focusKept(view.opener);
    plannerScroller()?.scrollTo({ top: view.scrollTop, behavior: 'instant' });
  };
  const title = el('h2', 'plan-trip-title');
  const badge = el('span', 'badge', lineName(leg));
  badge.style.background = colour;
  badge.style.color = textColour;
  title.append(badge);
  if (leg.headsign) title.append(` → ${placeName(leg.headsign)}`);
  panel.append(back, title);
  if (legs.length > 1) {
    const tabs = el('div', 'tabs plan-trip-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', s.planTripLegs);
    for (const { index, number, leg: option } of legs) {
      const tab = el('button', 'tab', s.planTripLeg(number!, lineName(option)));
      tab.type = 'button';
      tab.classList.toggle('on', index === view.index);
      tab.dataset.keep = `trip-tab:${index}`;
      tab.setAttribute('aria-pressed', String(index === view.index));
      tab.onclick = () => {
        if (index !== view.index) showTripLeg(view, itinerary, index);
      };
      tabs.append(tab);
    }
    panel.append(tabs);
  }
  if (leg.cancelled) panel.append(el('p', 'flag flag-bad', s.planCancelled));
  const boarding = boardingDetails(leg);
  if (boarding) panel.append(boardingDetail(leg, boarding));
  const stops = view.stops.get(view.index);
  if (!stops) {
    const note = el(
      'p',
      'muted',
      stops === undefined ? s.planTripStopsLoading : s.planTripStopsUnavailable,
    );
    note.setAttribute('role', 'status');
    panel.append(note);
  }
  const key = foldKey(itinerary, `trip:${view.index}`);
  if (stops?.before.length)
    panel.append(tripStopFold(stops.before, s.planTripStopsBefore, `${key}:before`));
  const change = journey.interchanges.some(({ arrivalIndex }) => arrivalIndex === view.index);
  panel.append(
    tripStopList(
      [leg.from, ...leg.intermediateStops, leg.to],
      leg.realTime && !leg.cancelled,
      leg.cancelled
        ? [s.planTripBoardingStop, s.planTripAlightingStop]
        : [s.planTripBoard, change ? s.planTripChange : s.planTripGetOff],
    ),
  );
  if (stops?.after.length)
    panel.append(tripStopFold(stops.after, s.planTripStopsAfter, `${key}:after`));
  return panel;
}

function routeRefreshButton(showLabel = false): HTMLButtonElement {
  const button = el('button', 'plan-page plan-refresh');
  const label = t().planRefresh;
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-disabled', String(status === 'loading'));
  button.append(
    icon('refresh'),
    el('span', 'plan-action-label', showLabel ? label : t().planRefreshShort),
  );
  button.onclick = () => {
    if (status !== 'loading') runPlan(undefined, { refresh: true });
  };
  return button;
}

function editTripButton(showLabel = false): HTMLButtonElement {
  const s = t();
  const button = el('button', 'plan-page plan-edit');
  button.type = 'button';
  button.title = s.planEditTrip;
  button.setAttribute('aria-label', s.planEditTrip);
  button.append(
    icon('pencil'),
    el('span', 'plan-action-label', showLabel ? s.planEditTrip : s.planEdit),
  );
  button.onclick = () => {
    if (formCollapsed) {
      formCollapsed = false;
      redraw();
    }
    mount?.querySelector<HTMLInputElement>('.plan-field input')?.focus();
  };
  return button;
}

function buildResults(): HTMLElement {
  const s = t();
  const box = el('div', 'panel plan-results');
  const mode = host.state.travelMode;
  const itinerary = openItinerary();
  if (tripView && itinerary) {
    box.append(buildTripStops(itinerary, tripView));
    return box;
  }

  if (status === 'loading') {
    box.appendChild(el('p', 'muted', s.planLoading));
    return box;
  }
  if (status === 'error') {
    box.appendChild(el('p', 'muted', statusDetail));
    const retry = el(
      'button',
      'plan-page plan-retry',
      statusDetail === s.planSavedExpired ? s.planSearchNow : s.planTryAgain,
    );
    retry.type = 'button';
    retry.disabled = !host.state.from || !host.state.to;
    retry.onclick = () => {
      runPlan(retryCursor, { restore: retryRestore, refresh: true, collapse: true });
    };
    if (statusRetry) box.appendChild(retry);
    if (!formCollapsed) box.appendChild(editTripButton(true));
    return box;
  }
  if (sharedUnavailable) {
    const note = el(
      'p',
      'plan-shared-notice',
      status === 'empty' ? s.planSharedEmpty : s.planSharedUnavailable,
    );
    note.setAttribute('role', 'status');
    box.appendChild(note);
  }
  if (refreshedJourneyUnavailable) {
    const note = el(
      'p',
      'plan-shared-notice',
      status === 'empty' ? s.planRefreshedJourneyEmpty : s.planRefreshedJourneyUnavailable,
    );
    if (status !== 'empty') note.setAttribute('role', 'status');
    box.append(note);
  }
  if (status === 'empty') {
    if (!sharedUnavailable) {
      const notice =
        mode === 'bike' ? s.planNoBikeRoute : mode === 'walk' ? s.planNoWalkRoute : s.planNothing;
      box.append(el('p', 'muted', notice));
    }
    if (mode === 'compare') box.append(el('p', 'muted', s.planNoStreetRoutes));
    const actions = el('div', 'plan-empty-actions');
    actions.appendChild(editTripButton(true));
    if (host.state.fare !== 'any' && (mode === 'transit' || mode === 'compare')) {
      const change = el('button', 'plan-page', s.planChangeTicket);
      change.type = 'button';
      change.onclick = () => {
        formCollapsed = false;
        optionsOpen = true;
        redraw();
        const selected = mount?.querySelector<HTMLInputElement>('.plan-fare:checked');
        selected?.focus({ preventScroll: true });
        selected?.closest('.plan-options')?.scrollIntoView({ block: 'nearest' });
      };
      actions.appendChild(change);
    }
    actions.appendChild(routeRefreshButton(true));
    box.appendChild(actions);
    return box;
  }
  if (!result) return box;

  const showTransit = mode === 'transit' || mode === 'compare';
  const hasTransit = result.itineraries.some((it) => !it.direct);
  const hasPages = !!(result.earlierCursor || result.laterCursor);
  if (mode !== 'transit') {
    const direct = el('section', 'plan-street-routes');
    const streetHeading = el(
      'h2',
      '',
      mode === 'compare'
        ? s.planStreetRoutes
        : mode === 'bike'
          ? s.planBikeRoute
          : s.planWalkingRoute,
    );
    streetHeading.id = 'plan-street-heading';
    direct.setAttribute('aria-labelledby', streetHeading.id);
    direct.append(streetHeading);
    const streetRows = el('div', 'plan-street-rows');
    const streetDetail = el('div', 'plan-street-detail');
    streetDetail.id = 'plan-street-detail';
    let cycling = false;
    let walking = false;
    result.itineraries.forEach((it, i) => {
      if (!it.direct || !matchesMode(mode, it)) return;
      if (it.legs.some(isBike)) cycling = true;
      else walking = true;
      streetRows.append(itineraryRow(it, i, streetDetail));
    });
    if (cycling || walking) direct.append(streetRows);
    if (streetDetail.childElementCount) direct.append(streetDetail);
    if (result.bikeError !== undefined && (mode === 'compare' || mode === 'bike')) {
      const bikeFail = planFailure(result.bikeError, navigator.onLine);
      const errBox = el('div', 'plan-street-error');
      errBox.append(el('p', 'muted plan-street-note', failureText(result.bikeError)));
      if (isRetryablePlanFailure(bikeFail)) {
        const retryBike = el('button', 'plan-page plan-retry', s.planTryAgain);
        retryBike.type = 'button';
        retryBike.onclick = () => {
          runPlan(resultCursor, { refresh: true, collapse: formCollapsed });
        };
        errBox.append(retryBike);
      }
      direct.append(errBox);
    }
    const notice =
      mode === 'bike'
        ? !cycling && result.bikeError === undefined && s.planNoBikeRoute
        : mode === 'walk'
          ? !walking && s.planNoWalkRoute
          : !cycling && !walking && result.bikeError === undefined
            ? s.planNoStreetRoutes
            : !cycling && result.bikeError === undefined
              ? s.planNoBikeRoute
              : !walking && s.planNoWalkRoute;
    if (notice) {
      direct.append(el('p', 'muted plan-street-note', notice));
    }
    box.append(direct);
  }

  if (!showTransit || (mode === 'compare' && !hasTransit && !hasPages)) return box;

  const transit = el('section', 'plan-transit-routes');
  const heading = el('div', 'plan-results-head');
  const transitTitle = el('h2', mode === 'compare' ? '' : 'sr-only', s.planConnections);
  transitTitle.id = 'plan-transit-heading';
  transit.setAttribute('aria-labelledby', transitTitle.id);
  (mode === 'compare' ? heading : transit).append(transitTitle);
  if (result.earlierCursor) {
    const earlier = el('button', 'plan-page', s.planEarlier);
    earlier.prepend(icon('chevron-left', 16));
    earlier.type = 'button';
    earlier.onclick = () => runPlan(result!.earlierCursor!);
    heading.appendChild(earlier);
  }
  if (heading.hasChildNodes()) transit.appendChild(heading);
  if (!hasTransit) transit.append(el('p', 'muted plan-street-note', s.planNoTransitRoutes));

  result.itineraries.forEach((it, i) => {
    if (!it.direct) transit.appendChild(itineraryRow(it, i));
  });

  if (result.laterCursor) {
    const later = el('button', 'plan-page plan-later', s.planLater);
    later.dataset.keep = 'later';
    later.append(icon('chevron-right', 16));
    later.type = 'button';
    later.onclick = () => runPlan(result!.laterCursor!);
    transit.appendChild(later);
  }
  box.append(transit);

  return box;
}

// ---------------------------------------------------------------------------
// Mounting
// ---------------------------------------------------------------------------

let mount: HTMLElement | null = null;

/** The saved list is gone; keep the keyboard in the planner without opening a field. */
function focusAfterSaved(): void {
  if (!mount) return;
  const target = mount.querySelector<HTMLElement>('.plan-edit, .plan-results');
  target?.focus({ preventScroll: true });
  // An empty planner has no results box on screen to take focus.
  if (target && document.activeElement === target) return;
  mount.tabIndex = -1;
  mount.focus({ preventScroll: true });
}

function openSavedJourney(entry: SavedJourney, mode: 'open' | 'live'): void {
  applySavedJourney(host.state, entry, mode);
  fieldText.from = entry.from.name;
  fieldText.to = entry.to.name;
  formCollapsed = onPhone();
  // A list left open would keep the trip being loaded off screen.
  savedOpen = false;
  host.persist();
  runPlan(undefined, { restore: true, refresh: mode === 'live', collapse: onPhone() });
}

function buildSavedJourneys(): HTMLElement | null {
  if (!savedJourneys.length) return null;
  const s = t();
  const hasActiveOutput = !!result?.itineraries.length || status !== 'idle';
  const initialOpen = savedOpen ?? !hasActiveOutput;
  const details = el('details', 'panel plan-saved');
  details.open = initialOpen;
  details.ontoggle = () => {
    if (!details.isConnected) return;
    if (savedOpen === null && details.open === initialOpen) return;
    savedOpen = details.open;
  };

  const summary = el('summary', 'plan-saved-summary');
  summary.dataset.savedFocus = 'summary';
  const title = el('span', 'plan-saved-title');
  title.append(icon('bookmark', 16), el('span', '', s.planSavedCount(savedJourneys.length)));
  const chevron = icon('chevron-down', 16);
  chevron.classList.add('plan-disclosure-chevron');
  summary.append(title, chevron);
  details.appendChild(summary);

  const body = el('div', 'plan-saved-body');
  const list = el('ul', 'plan-saved-list');
  const now = new Date();

  for (const [entryIndex, entry] of savedJourneys.entries()) {
    const li = el('li', 'plan-saved-item');
    const start = new Date(entry.summary.start);
    const end = new Date(entry.summary.end);
    const routeLabel = `${entry.from.name} → ${entry.to.name}`;

    const openBtn = el('button', 'plan-saved-open');
    openBtn.dataset.savedFocus = `open:${entry.id}`;
    openBtn.type = 'button';
    openBtn.onclick = () => openSavedJourney(entry, 'open');

    openBtn.appendChild(el('span', 'plan-saved-route', routeLabel));
    if (start <= now && now <= end)
      openBtn.appendChild(el('span', 'plan-saved-now', s.planUnderWay));

    const whenRow = el('span', 'plan-saved-when');
    const day = dayLabel(start, now, entry.summary.startTz);
    const over = daysAfter(start, end, entry.summary.endTz);
    const span = `${clockAt(start, entry.summary.startTz)} → ${clockAt(end, entry.summary.endTz)}${over ? ` +${over}` : ''}`;
    whenRow.textContent = [day, span, formatDuration(entry.summary.seconds)]
      .filter(Boolean)
      .join(' · ');
    openBtn.appendChild(whenRow);

    const detailParts: string[] = [];
    if (entry.summary.lines.length) detailParts.push(entry.summary.lines.join(' → '));
    if (entry.summary.direct) {
      detailParts.push(entry.summary.bikeSeconds > 0 ? s.planWholeWayBike : s.planWholeWayWalk);
    } else {
      detailParts.push(s.planTransfers(entry.summary.transfers));
    }
    if (detailParts.length) {
      openBtn.appendChild(el('span', 'plan-saved-meta', detailParts.join(' · ')));
    }

    const controls = el('div', 'plan-saved-controls');
    const liveBtn = el('button', 'plan-page plan-saved-live');
    liveBtn.dataset.savedFocus = `live:${entry.id}`;
    liveBtn.type = 'button';
    liveBtn.append(icon('refresh', 14), el('span', '', s.planSavedCheckLive));
    liveBtn.onclick = () => openSavedJourney(entry, 'live');

    const removeBtn = el('button', 'plan-saved-remove');
    removeBtn.dataset.savedFocus = `remove:${entry.id}`;
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', s.planSavedRemove(routeLabel));
    removeBtn.title = s.planSavedRemove(routeLabel);
    removeBtn.appendChild(icon('x', 16));
    removeBtn.onclick = () => {
      savedJourneys = removeSavedJourney(savedJourneys, entry.id);
      saveSavedJourneys(savedJourneys);
      redraw();
      const remaining = mount?.querySelectorAll<HTMLButtonElement>('.plan-saved-remove');
      const next = remaining?.[Math.min(entryIndex, remaining.length - 1)];
      if (next) next.focus({ preventScroll: true });
      else focusAfterSaved();
    };

    controls.append(liveBtn, removeBtn);
    li.append(openBtn, controls);
    list.appendChild(li);
  }

  body.appendChild(list);
  const foot = el('div', 'plan-saved-foot');
  foot.appendChild(el('span', 'muted', s.planSavedNote));
  const clearBtn = el('button', 'plan-saved-clear', s.planSavedClearAll);
  clearBtn.type = 'button';
  clearBtn.onclick = () => {
    savedJourneys = [];
    saveSavedJourneys(savedJourneys);
    redraw();
    focusAfterSaved();
  };
  foot.appendChild(clearBtn);
  body.appendChild(foot);
  details.appendChild(body);
  return details;
}

function redraw(): void {
  if (!mount) return;
  const focused = mount.querySelector<HTMLInputElement>('.plan-field input:focus');
  const overview = mount.querySelector<HTMLButtonElement>('.itin:focus')?.dataset.itinerary;
  const saveFocused = mount.querySelector<HTMLButtonElement>('.itin-save:focus')?.dataset.itinerary;
  const savedFocused = mount.querySelector<HTMLElement>('[data-saved-focus]:focus')?.dataset
    .savedFocus;
  const sliderFocused = !!mount.querySelector('.plan-range:focus');
  const refreshFocused = !!mount.querySelector('.plan-refresh:focus, .plan-retry:focus');
  const bahnCardFocused = !!mount.querySelector('.plan-bahncard:focus');
  const fareFocused = !!mount.querySelector('.plan-fare:focus');
  const whenFocused = mount.querySelector<HTMLElement>('[data-when]:focus')?.dataset.when;
  const kept = keptKey(document.activeElement);
  const focusedChip = [...mount.querySelectorAll('.plan-options .chip')].findIndex(
    (chip) => chip === document.activeElement,
  );
  mount.innerHTML = '';
  const results = buildResults();
  cancelClosedTicketComparison(results);
  results.id = 'journey-results';
  results.tabIndex = -1;
  const count =
    result?.itineraries.filter((it) => matchesMode(host.state.travelMode, it)).length ?? 0;
  if (!formCollapsed && status === 'idle' && count) {
    const jump = el('button', 'plan-jump', t().planResults(count));
    jump.type = 'button';
    jump.setAttribute('aria-controls', results.id);
    jump.onclick = () => {
      results.focus({ preventScroll: true });
      results.scrollIntoView({ block: 'start' });
    };
    mount.appendChild(jump);
  }
  if (status !== 'idle') {
    results.classList.add('plan-status');
    results.setAttribute('role', 'status');
  }
  if (formCollapsed) {
    const summary = el('div', 'panel plan-trip-summary');
    summary.appendChild(
      el('strong', '', `${host.state.from?.name ?? ''}\u00A0→ ${host.state.to?.name ?? ''}`),
    );
    const s = t();
    const summaryTime = replayTime ?? host.state.time;
    const when = summaryTime
      ? `${host.state.arriveBy ? s.planArriveBy : s.planDepartAt} ${summaryTime.toLocaleString(navigator.language, { timeZone: 'Europe/Berlin', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
      : s.planLeaveNow;
    const mode = host.state.travelMode;
    const bike =
      host.state.bikeMinutes && (mode === 'transit' || mode === 'compare')
        ? s.planBikeSummary(host.state.bikeMinutes)
        : mode === 'bike' && isBikeRoutingEnabled()
          ? bikeStyleSummaryText(host.state.bikeRoute)
          : '';
    summary.appendChild(el('p', 'muted', [when, bike].filter(Boolean).join(', ')));
    if (status !== 'error' && status !== 'empty') {
      summary.append(editTripButton(), routeRefreshButton());
    } else if (status === 'error') summary.append(editTripButton(true));
    if (isBikeRoutingEnabled() && (mode === 'bike' || mode === 'compare')) {
      const stylePanel = el('div', 'panel plan-bike-style-card');
      stylePanel.appendChild(buildBikeStylePanel(mode === 'compare'));
      mount.append(summary, buildTravelModes(), stylePanel, results);
    } else {
      mount.append(summary, buildTravelModes(), results);
    }
  } else mount.append(buildForm(), results);
  const savedSection = buildSavedJourneys();
  if (savedSection) {
    if (!result || status !== 'idle') mount.appendChild(savedSection);
    else results.before(savedSection);
  }
  syncFocusedPart();
  if (overview !== undefined) {
    mount
      .querySelector<HTMLButtonElement>(`.itin[data-itinerary="${overview}"]`)
      ?.focus({ preventScroll: true });
  }
  if (saveFocused !== undefined) {
    mount
      .querySelector<HTMLButtonElement>(`.itin-save[data-itinerary="${saveFocused}"]`)
      ?.focus({ preventScroll: true });
  }
  if (sliderFocused)
    mount.querySelector<HTMLInputElement>('.plan-range')?.focus({ preventScroll: true });
  if (refreshFocused) {
    mount
      .querySelector<HTMLButtonElement>('.plan-refresh, .plan-retry')
      ?.focus({ preventScroll: true });
  }
  if (whenFocused)
    mount
      .querySelector<HTMLElement>(`[data-when="${whenFocused}"]`)
      ?.focus({ preventScroll: true });
  if (fareFocused)
    mount.querySelector<HTMLInputElement>('.plan-fare:checked')?.focus({ preventScroll: true });
  if (focusedChip >= 0)
    mount
      .querySelectorAll<HTMLButtonElement>('.plan-options .chip')
      [focusedChip]?.focus({ preventScroll: true });
  if (bahnCardFocused) {
    mount.querySelector<HTMLSelectElement>('.plan-bahncard')?.focus({ preventScroll: true });
  }
  // Selection and arriving route results rebuild the form without ending typing.
  if (savedFocused) {
    const target = mount.querySelector<HTMLElement>(
      `[data-saved-focus="${CSS.escape(savedFocused)}"]`,
    );
    target?.focus({ preventScroll: true });
    // A closed list cannot hold focus, so the keyboard lands on its header.
    if (target && document.activeElement !== target)
      mount.querySelector<HTMLElement>('.plan-saved-summary')?.focus({ preventScroll: true });
  }
  if (focused) {
    const input = mount.querySelector<HTMLInputElement>(`input[name="${focused.name}"]`);
    input?.focus({ preventScroll: true });
    if (input) input.setSelectionRange(focused.selectionStart, focused.selectionEnd);
  }
  if (kept) focusKept(kept);
  syncMissedPreview();
  syncNow();
}

// ---------------------------------------------------------------------------
// The open journey as time passes
// ---------------------------------------------------------------------------

/** What stands for an element across a redraw. */
const keptKey = (node: Element | null): string | undefined =>
  mount?.contains(node) ? node?.closest<HTMLElement>('[data-keep]')?.dataset.keep : undefined;

const findKept = (key: string) =>
  mount?.querySelector<HTMLElement>(`[data-keep="${CSS.escape(key)}"]`) ?? null;

function focusKept(key: string): void {
  const target = findKept(key);
  if (target?.classList.contains('missed')) focusMissed(target);
  else target?.focus({ preventScroll: true });
}

function plannerScroller(): HTMLElement | null {
  let scroller = mount?.parentElement ?? null;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement;
  return scroller;
}

/** Run something that changes the list without what is being read moving away. */
function keepingPlace(change: () => void): void {
  const scroller = plannerScroller();
  const view = scroller?.getBoundingClientRect();
  const inView = (node: HTMLElement) => {
    const { top, height } = node.getBoundingClientRect();
    return height > 0 && !!view && top >= view.top && top < view.bottom;
  };
  // The form stands above the list: a field in use on screen stays put if nothing is scrolled.
  const field = mount?.querySelector<HTMLElement>('.plan-form :focus');
  if (field && inView(field)) return change();
  // What has the keyboard is what is being read; else whatever is topmost.
  const nodes = [...(mount?.querySelectorAll<HTMLElement>('[data-keep]') ?? [])].filter(inView);
  const anchor = nodes.find((node) => node.contains(document.activeElement)) ?? nodes[0];
  const key = anchor?.dataset.keep;
  const before = anchor?.getBoundingClientRect().top;
  change();
  // At the very top there is nothing above to be pushed away by.
  if (!scroller || !scroller.scrollTop || !key || before === undefined) return;
  const after = findKept(key)?.getBoundingClientRect().top;
  // Writing even the same offset would stop a scroll that is still gliding.
  if (after !== undefined && Math.abs(after - before) >= 1) scroller.scrollTop += after - before;
}

const openItinerary = (): Itinerary | null =>
  status === 'idle' && expanded !== null ? (result?.itineraries[expanded] ?? null) : null;

const ageOf = (itinerary: Itinerary): Date =>
  updatedAt.get(itinerary) ?? result?.fetchedAt ?? new Date();

/** How old the times are, and a way to ask again. Filled in by `syncAge`. */
function ageNote(itinerary: Itinerary): HTMLElement {
  const box = el('div', 'journey-age');
  box.appendChild(el('span', 'journey-age-text'));
  const button = el('button', 'journey-update', t().planUpdate);
  button.type = 'button';
  button.dataset.keep = 'update';
  button.setAttribute('aria-label', t().planUpdateLabel);
  button.onclick = () => refreshOpen(true);
  box.appendChild(button);
  syncAge(box, itinerary, new Date());
  return box;
}

function syncAge(box: Element, itinerary: Itinerary, now: Date): void {
  const s = t();
  const text = box.querySelector('.journey-age-text')!;
  const button = box.querySelector<HTMLButtonElement>('.journey-update')!;
  const loading = refreshing?.itinerary === itinerary;
  const failed = failedRefresh?.itinerary === itinerary;
  const minutes = Math.floor((now.getTime() - ageOf(itinerary).getTime()) / 60_000);
  const said = loading
    ? s.planUpdating
    : [failed ? s.planUpdateFailed : '', s.planUpdated(minutes)].filter(Boolean).join(' ');
  if (text.textContent !== said) text.textContent = said;
  // Kept focusable while it works, so the keyboard does not lose its place.
  button.setAttribute('aria-disabled', String(loading));
  button.hidden = !canRefresh(itinerary, now);
}

/** Speaks from outside the list, which a redraw empties. */
let announcer: HTMLElement | null = null;
function say(text: string): void {
  if (!announcer) {
    announcer = el('div', 'sr-only');
    announcer.setAttribute('role', 'status');
    document.body.appendChild(announcer);
  }
  announcer.textContent = text;
}

/** The step the rider is on, for telling a new one from the same one a minute later. */
let saidStep = '';

/**
 * Lay the present moment over the open journey: how old its times are, the next
 * thing to do, and which steps are behind. Costs no request, so it runs on a clock.
 */
function syncNow(ticking = false): void {
  const itinerary = openItinerary();
  const wrap =
    mount?.querySelector<HTMLElement>('.plan-street-detail') ??
    mount?.querySelector<HTMLElement>('.itin-wrap.open');
  if (!itinerary || !wrap) {
    saidStep = '';
    return;
  }
  estimateOpen();
  const s = t();
  const now = new Date();
  const age = wrap.querySelector('.journey-age');
  if (age) syncAge(age, itinerary, now);
  const changes = journeyView(itinerary).interchanges;
  for (const block of wrap.querySelectorAll<HTMLElement>('.missed')) {
    const key = block.dataset.missed;
    if (!key || !expiredMissed(missed.get(key), itinerary)) continue;
    const problem = journeyProblems(itinerary, changes)[0];
    const change = changes.find(
      (item) => item.number === Number(block.closest<HTMLElement>('.interchange')?.dataset.change),
    );
    const lookup = change
      ? lookupForChange(itinerary, change)
      : problem
        ? lookupForProblem(itinerary, problem)
        : null;
    if (lookup?.key !== key) continue;
    missed.delete(key);
    fillMissed(block, itinerary, lookup);
  }
  for (const badge of wrap.querySelectorAll<HTMLElement>('.interchange-forecast')) {
    const change = changes[Number(badge.closest<HTMLElement>('.interchange')?.dataset.change) - 1];
    const margin = change ? forecastTransferMargin(change, ageOf(itinerary), now) : null;
    const label = margin === null ? '' : s.planCatchForecast(margin);
    if (badge.textContent !== label) badge.textContent = label;
    badge.hidden = margin === null;
  }

  const over = now.getTime() > itinerary.end.getTime() + LIVE_BEHIND;
  const alert = wrap.querySelector<HTMLElement>('.journey-alert');
  // Nothing to be done any more about a journey long finished.
  if (alert) alert.hidden = over;

  const step = isCurrent(itinerary, now) ? journeyNow(itinerary, now) : null;
  const box = wrap.querySelector<HTMLElement>('.journey-now');
  // A broken journey has no next step to give; the banner leads on from there.
  const words = step && step.phase !== 'broken' ? nowWords(itinerary, step, now) : null;
  if (box) {
    box.hidden = !words;
    if (words) {
      if (!box.childElementCount)
        box.append(el('strong', 'journey-now-lead'), el('span', 'journey-now-detail'));
      const [lead, detail] = box.children;
      if (lead.textContent !== words.lead) lead.textContent = words.lead;
      if (detail.textContent !== words.detail) detail.textContent = words.detail;
    }
  }

  const key = step ? `${journeyIdentity(itinerary)}#${step.phase}#${step.legIndex}` : '';
  if (ticking && key && key !== saidStep && words) say(words.lead);
  saidStep = key;

  const started = !!step && (step.done > 0 || !['leave', 'board'].includes(step.phase));
  for (const row of wrap.querySelectorAll<HTMLElement>('.leg-list > li')) {
    const leg = row.dataset.leg === undefined ? null : Number(row.dataset.leg);
    const change = row.dataset.change === undefined ? null : Number(row.dataset.change);
    const atChange = step?.change?.number ?? null;
    const current =
      !!step &&
      step.phase !== 'over' &&
      (atChange !== null ? change === atChange : leg !== null && leg === step.legIndex);
    // A finished journey is all read alike, so none of it is dimmed.
    const done =
      started &&
      step.phase !== 'over' &&
      !current &&
      (leg !== null
        ? leg < step.done
        : change !== null &&
          (journeyView(itinerary).interchanges[change - 1]?.departureIndex ?? Infinity) <=
            step.done);
    row.classList.toggle('is-now', current);
    row.classList.toggle('is-done', done);
    if (current) row.setAttribute('aria-current', 'step');
    else row.removeAttribute('aria-current');
    let tag = row.querySelector<HTMLElement>('.step-tag');
    if (!current && !done) tag?.remove();
    else {
      if (!tag) {
        tag = el('span', 'step-tag');
        // Under the time of a leg, whose other columns are taken.
        if (leg === null) row.prepend(tag);
        else row.querySelector('.leg-time')?.append(tag);
      }
      tag.classList.toggle('sr-only', done);
      const label = done ? s.planDoneTag : s.planNowTag;
      if (tag.textContent !== label) tag.textContent = label;
    }
  }
}

/** The next thing to do in a few words, and what goes with it. */
function nowWords(
  itinerary: Itinerary,
  step: JourneyNow,
  now: Date,
): { lead: string; detail: string } | null {
  const s = t().planNow;
  const { legs } = itinerary;
  const clock = (place: LegPlace) => {
    const at = place.actual ?? place.scheduled;
    return at ? clockAt(at, place.tz) : t().planTimeUnknown;
  };
  const platform = (place: LegPlace) =>
    place.track ? `, ${platformText(place.track, place)}` : '';
  const last = legs[legs.length - 1];
  if (step.phase === 'over') return last ? { lead: s.over(clock(last.to)), detail: '' } : null;
  const leg = step.legIndex === null ? null : legs[step.legIndex];
  if (!leg) return null;

  const minutes = step.until
    ? Math.floor(step.until.getTime() / 60_000) - Math.floor(now.getTime() / 60_000)
    : null;
  const countdown =
    minutes === null ? '' : minutes < 1 ? s.now : s.in(formatDuration(minutes * 60));
  const live = leg.transit && leg.realTime;
  const note = leg.transit && !live ? s.planned : '';
  const nextService = legs.find((l, i) => i > step.legIndex! && l.transit);
  let lead: string;
  let rest: string[];
  switch (step.phase) {
    case 'leave':
      lead = s.leave(clock(leg.from));
      rest = [
        (isBike(leg) ? s.cycleTo : s.walkTo)(placeName(leg.to.name)),
        nextService ? s.thenBoard(lineName(nextService), clock(nextService.from)) : '',
      ];
      break;
    case 'street':
      lead = (isBike(leg) ? s.cycleTo : s.walkTo)(placeName(leg.to.name));
      if (itinerary.direct) {
        const distance = leg.metres === null ? '' : formatDistance(leg.metres);
        const trip = [formatDuration(leg.seconds), distance].filter(Boolean).join(', ');
        return { lead, detail: `${t().planStreetArriveAround(clock(leg.to))}. ${trip}.` };
      }
      rest = [
        s.by(clock(leg.to)),
        nextService
          ? s.thenBoard(lineName(nextService), clock(nextService.from)) + platform(nextService.from)
          : '',
      ];
      break;
    case 'board':
      lead = s.board(lineName(leg), clock(leg.from)) + platform(leg.from);
      rest = [
        s.at(placeName(leg.from.name)),
        leg.headsign ? s.towards(placeName(leg.headsign)) : '',
      ];
      break;
    case 'change': {
      const { change } = step;
      const walk = change?.walkingSeconds ?? 0;
      const arrived = change?.arrival.actual ?? change?.arrival.scheduled;
      const walking = !!arrived && now.getTime() < arrived.getTime() + walk * 1000;
      lead = s.change(lineName(leg), clock(leg.from)) + platform(leg.from);
      rest = [
        walking && walk
          ? s.walkFirst(formatDuration(walk), placeName(leg.from.name))
          : s.at(placeName(leg.from.name)),
      ];
      break;
    }
    default: {
      lead = s.getOff(placeName(leg.to.name), clock(leg.to)) + platform(leg.to);
      const change = journeyView(itinerary).interchanges.find(
        (c) => c.arrivalIndex === step.legIndex,
      );
      const onwards = change ? legs[change.departureIndex] : null;
      // Not promised once it no longer works; the banner says why.
      const works = onwards && !onwards.cancelled && changeRoom(change!) !== 'gone';
      rest = [
        onwards
          ? works
            ? s.thenChange(lineName(onwards), clock(onwards.from))
            : ''
          : step.legIndex! < legs.length - 1
            ? s.thenWalk(placeName(last.to.name))
            : s.lastStop,
      ];
    }
  }
  return { lead, detail: [countdown, ...rest, note].filter(Boolean).join('. ') + '.' };
}

/**
 * Ask how the open journey is running. Unasked, only while the planner is on
 * screen, near the journey's time, and once its times are stale; never two at
 * once. The list, the scroll and the keyboard stay put, and a failure leaves the
 * old times standing with their age beside them.
 */
function refreshOpen(asked = false): void {
  const itinerary = openItinerary();
  if (!itinerary) return;
  const now = new Date();
  // One cut off by the phone going to sleep is past its time, whether or not the
  // timer that ends it has run yet.
  if (refreshing?.itinerary === itinerary && now.getTime() - refreshing.at < REFRESH_LIMIT) return;
  if (!canRefresh(itinerary, now)) return;
  if (!asked) {
    if (now.getTime() - ageOf(itinerary).getTime() < staleAfter(itinerary, now)) return;
    if (failedRefresh?.itinerary === itinerary && now.getTime() - failedRefresh.at < RETRY_AFTER)
      return;
  }
  refreshing?.ac.abort();
  const ac = new AbortController();
  const current = { itinerary, ac, at: now.getTime() };
  refreshing = current;
  failedRefresh = null;
  // A request that never ends would stand in the way of every later one.
  const timeout = window.setTimeout(() => ac.abort(), REFRESH_LIMIT);
  syncNow();
  refreshJourney(itinerary, now, ac.signal)
    .then(async (next) => {
      await estimateNext(next);
      return next;
    })
    .then((next) => {
      if (refreshing !== current) return;
      refreshing = null;
      const before = problemTexts(itinerary);
      updatedAt.set(next, new Date());
      if (!replaceItinerary(itinerary, next)) return;
      if (next.legs.some((leg) => leg.dbLive)) host.onDbLiveUsed();
      host.onRetimed();
      showDisruptions();
      const broke = problemTexts(next).filter((text) => !before.includes(text));
      if (broke.length) say(broke.join(' '));
      else if (asked) say(t().planUpdateDone);
    })
    .catch(() => {
      // Superseded by a newer request, which has taken the slot.
      if (refreshing !== current) return;
      refreshing = null;
      failedRefresh = { itinerary, at: Date.now() };
      syncNow();
      if (asked) say(t().planUpdateFailed);
    })
    .finally(() => window.clearTimeout(timeout));
}

/** When a journey was last asked about in full, for the one that is open. */
const estimatedAt = new WeakMap<Itinerary, number>();
/** How old the estimates of a journey that is not updated may get before they are worked out again. */
const ESTIMATES_LAST = 2 * 60_000;
/** Newer times wait this long for the estimates that go with them. */
const ESTIMATE_PATIENCE = 5000;

/** The estimates have come in: into the list as it stands. */
function showEstimates(): void {
  host.onDbLiveUsed();
  host.onEstimatesUsed();
  keepingPlace(redrawInPlace);
}

/**
 * Estimate every stop of the open journey. The list only has its two ends. An update brings
 * new ones along, so this is for a journey just opened, or one that cannot be updated.
 */
function estimateOpen(): void {
  const itinerary = openItinerary();
  const now = new Date();
  if (!itinerary || !isCurrent(itinerary, now)) return;
  const at = estimatedAt.get(itinerary);
  if (at !== undefined && (canRefresh(itinerary, now) || +now - at < ESTIMATES_LAST)) return;
  estimatedAt.set(itinerary, +now);
  const had = itinerary.legs.some((leg) => leg.estimate);
  void estimateDelays([itinerary], 'all', now).then((found) => {
    // Also where none is left, so that the old ones go.
    if ((found || had) && result?.itineraries.includes(itinerary)) showEstimates();
  });
}

/** The estimates of a journey about to be shown with newer times: with them, or late. */
async function estimateNext(next: Itinerary): Promise<void> {
  estimatedAt.set(next, Date.now());
  const patience = new Promise<false>((resolve) =>
    window.setTimeout(() => resolve(false), ESTIMATE_PATIENCE),
  );
  const coming = estimateDelays([next], 'all');
  if (await Promise.race([coming.then(() => true), patience])) {
    if (await coming) host.onEstimatesUsed();
    return;
  }
  void coming.then((found) => {
    if (found && result?.itineraries.includes(next)) showEstimates();
  });
}

/** Put newer times in a journey's place in the list; false if it is gone from there. */
function replaceItinerary(old: Itinerary, next: Itinerary): boolean {
  const index = result?.itineraries.indexOf(old) ?? -1;
  if (!result || index < 0) return false;
  result = { ...result, itineraries: result.itineraries.map((it) => (it === old ? next : it)) };
  if (host.state.selected === index) host.onItineraryTimes(next);
  keepingPlace(redrawInPlace);
  return true;
}

const problemTexts = (itinerary: Itinerary): string[] =>
  journeyProblems(itinerary, journeyView(itinerary).interchanges).map((problem) =>
    problemText(itinerary, problem),
  );

let watching = false;
/** Often enough that a minute is never shown long after it has passed. */
const TICK = 10_000;

function watchClock(): void {
  if (watching) return;
  watching = true;
  const tick = () => {
    if (document.hidden || !openItinerary()) return;
    keepingPlace(() => syncNow(true));
    // Not for a list the rider has left behind for another part of the app.
    if (mount?.getClientRects().length) refreshOpen();
  };
  window.setInterval(tick, TICK);
  const back = () => {
    if (!document.hidden) tick();
  };
  document.addEventListener('visibilitychange', back);
  // A page restored from the back-forward cache may only say so here.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) back();
  });
}

function unkeyedResultDetails(): HTMLDetailsElement[] {
  return [
    ...(mount?.querySelectorAll<HTMLDetailsElement>('.plan-results details:not([data-fold])') ??
      []),
  ];
}

/**
 * For news that arrives on its own: the list is drawn anew, so a field in
 * use, its suggestions and its picker are left alone, and focus and open
 * sections stay where the reader has them. A control with no key is found by
 * position. Answers about a missed change go back to their buttons, so what is
 * in there does not count, and is found by its journey and change.
 */
function redrawInPlace(): void {
  const list = mount?.querySelector<HTMLElement>('.plan-results');
  if (!list) return;
  const picker = mount?.querySelector<HTMLElement>('.plan-travel-modes');
  if (picker) syncTravelDurations(picker);
  const controls = () =>
    [...list.querySelectorAll<HTMLElement>('button, summary, a[href]')].filter(
      (control) => !control.closest('.missed'),
    );
  // A keyed fold is `buildResults`'s to restore: news can add one and move the rest.
  const active = list.contains(document.activeElement)
    ? (document.activeElement as HTMLElement)
    : null;
  const row = active?.dataset.itinerary;
  const kept = keptKey(active);
  const focused = active ? controls().indexOf(active) : -1;
  const asked = active?.closest<HTMLElement>('.missed')?.dataset.missed;
  const open = unkeyedResultDetails().map((d) => d.open);
  const updated = buildResults();
  cancelClosedTicketComparison(updated);
  list.replaceChildren(...updated.childNodes);
  unkeyedResultDetails().forEach((d, i) => (d.open = open[i] ?? false));
  syncFocusedPart();
  // A journey's row and its save button.
  if (row !== undefined)
    list
      .querySelector<HTMLElement>(`.${active!.classList[0]}[data-itinerary="${row}"]`)
      ?.focus({ preventScroll: true });
  if (kept) focusKept(kept);
  if (focused >= 0 && !list.contains(document.activeElement))
    controls()[focused]?.focus({ preventScroll: true });
  if (asked)
    list
      .querySelector<HTMLElement>(`.missed[data-missed="${CSS.escape(asked)}"] button`)
      ?.focus({ preventScroll: true });
  syncMissedPreview();
  syncNow();
}

export function renderPlanner(container: HTMLElement, h: PlannerHost): void {
  host = h;
  mount = container;
  bahnCard = loadBahnCard();
  savedStart = loadSavedStart();
  savedJourneys = loadSavedJourneys();
  watchClock();
  redraw();
}

/** Say that the scores of the journeys on show are being fetched again. */
export function setPlannerPunctualityPending(): void {
  punctualityPending = true;
  if (result) keepingPlace(redrawInPlace);
}

/** Supply loaded punctuality data so selected journeys display delay & transfer reliability. */
export function setPlannerPunctuality(file: PunctualityFile | null): void {
  punctualityData = file;
  punctualityPending = false;
  if (result) keepingPlace(redrawInPlace);
}

/**
 * Seed an end of the journey from somewhere else in the app - the station
 * popup's "Directions from/to here". Searches straight away when that completes
 * the pair, because the click already said what the rider wants.
 */
export function setPlannerPlace(which: 'from' | 'to', place: Place): void {
  if (!host) return;
  formCollapsed = false;
  if (which === 'from') host.state.from = place;
  else host.state.to = place;
  fieldText[which] = place.name;
  recordRecentPlace(place);
  host.persist();
  if (readyToPlan()) query(onPhone());
  else redraw();
}

/** Re-show whatever the URL restored, once the planner is on screen. */
export function restorePlannerResult(): void {
  if (host?.state.from && host?.state.to) runPlan(undefined, { restore: true, collapse: true });
}

/** Select an itinerary by index (e.g. clicking an alternative route on the map). */
export function selectPlannerItinerary(index: number, focus = false): void {
  const itinerary = result?.itineraries[index];
  if (!host || !itinerary || !matchesMode(host.state.travelMode, itinerary)) return;
  if (host.state.selected === index && expanded === index) return;
  host.state.selected = index;
  expanded = index;
  syncSharedJourney();
  showSelected();
  host.persist();
  redraw();
  const row = mount?.querySelector<HTMLElement>(`.itin[data-itinerary="${index}"]`);
  row?.scrollIntoView({ block: 'nearest' });
  // Chosen by keyboard from the map, where the label it sat on is now gone.
  if (focus) row?.focus({ preventScroll: true });
}

/** Mark the row whose route is being pointed at on the map. */
export function setPlannerLinked(index: number | null): void {
  mount?.querySelectorAll<HTMLElement>('.itin').forEach((row) => {
    row.parentElement!.classList.toggle('linked', Number(row.dataset.itinerary) === index);
  });
}

/** Focus or toggle a leg or interchange from a map click, synced with the sidebar. */
export function focusPlannerPart(focus: JourneyFocus): void {
  if (!host) return;
  if (focus === null) {
    focusedPart = null;
    host.onFocus(null);
    syncFocusedPart();
    return;
  }
  // The map can be tapped while every row is closed: open the one it draws.
  if (expanded === null && host.state.selected !== null) {
    expanded = host.state.selected;
    redraw();
  }
  selectPart(focus);
  if (focusedPart) {
    mount
      ?.querySelector<HTMLElement>(
        `[data-focus-kind="${focusedPart.kind}"][data-focus-index="${focusedPart.index}"]`,
      )
      ?.scrollIntoView({ block: 'nearest' });
  }
}

export function planAlternative(from: Place, to: Place, day: string, departure: string) {
  const time = noticeInstant(day, departure);
  if (!host || !Number.isFinite(time.getTime())) return;
  formCollapsed = false;
  Object.assign(host.state, { from, to, time, arriveBy: false });
  fieldText.from = from.name;
  fieldText.to = to.name;
  host.persist();
  query(onPhone());
}

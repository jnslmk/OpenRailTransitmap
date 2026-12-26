/** UI strings. The interface is English; station and line names stay German. */

import type { ClosureDirection, ClosureEffect } from '../shared/closures.ts';
import type { DisruptionEffect, DisruptionMode } from '../shared/disruptions.ts';
import type { PlanFailure } from './plan-failure.ts';

export interface Strings {
  search: string;
  linesInView: string;
  noResults: string;
  noStations: string;
  noPlaces: string;
  placesHeading: string;
  searchingPlaces: string;
  placesUnavailable: string;
  searchGo: string;
  searchGoTo: (name: string) => string;
  stationsNearby: string;
  stationsNationwide: string;
  loadingStations: string;
  stationSearchHint: string;
  moreMatches: (n: number) => string;
  showFiltered: string;
  showLine: string;
  lineInView: string;
  lineOutsideShort: string;
  centeredOnMap: string;
  locateFailed: string;
  retry: string;
  coverage: string;
  sourcesAndInfo: string;
  dataSources: string;
  buildDetails: string;
  delayBreakdown: string;
  possibleReasons: string;
  anotherDay: string;
  noTrainChanges: string;
  coverageUnknown: string;
  stationScore: (threshold: number, period: string) => string;
  stationSections: string;
  stationDeparturesTab: string;
  stationLinesTab: string;
  departureShareHere: (pct: number) => string;
  departureShareLine: (pct: number) => string;
  estimatedShort: string;
  departureEstimateNote: (threshold: number) => string;
  stationShare: (pct: number) => string;
  noStationScore: string;
  scheduled: (n: number) => string;
  atLeast: (delay: string) => string;
  pastPlan: (effect: string) => string;
  planExpired: string;
  undatedPlan: string;
  operatorOnly: (n: number) => string;
  planResults: (n: number) => string;
  modes: string;
  longdistance: string;
  regional: string;
  suburban: string;
  subway: string;
  tram: string;
  bustrunk: string;
  bus: string;
  coach: string;
  operator: string;
  operators: string;
  allOperators: string;
  noOperatorsInView: string;
  station: string;
  stations: string;
  lines: string;
  restrictionSymbols: string;
  close: string;
  clearSelection: string;
  network: string;
  stopSymbols: string;
  noLinesInView: string;
  loadingLinesInView: string;
  stopOne: string;
  stopShared: string;
  stopSkipped: string;
  resizePanel: string;
  resizeHint: string;
  resizeHintHidden: string;
  minimizePanel: string;
  expandPanel: string;
  panelPeek: string;
  sheetPlan: string;
  back: string;
  filters: string;
  allFilters: string;
  modesOff: (names: string) => string;
  operatorsOff: (n: number) => string;
  operatorsAllOff: string;
  closuresOff: string;
  details: string;
  lineDetails: string;
  loadingPunctuality: string;
  punctualityInDetails: string;
  uicRef: string;
  stopRef: string;
  punctualityUnavailable: string;
  fullscreen: string;
  exitFullscreen: string;
  locate: string;
  locateDenied: string;
  locateError: string;
  zoomIn: string;
  zoomOut: string;
  northUp: string;
  lineCount: (n: number) => string;
  linesHere: (n: number) => string;
  stationCount: (n: number) => string;
  loading: string;
  dataDate: string;
  loadingDepartures: string;
  departuresUnavailable: string;
  departuresNoLive: string;
  noDepartures: string;
  cancelled: string;
  departureUnconfirmed: string;
  scheduledOnly: string;
  platform: (n: string) => string;
  liveAttribution: string;
  platformWas: (n: string) => string;
  trainNotes: Readonly<Record<string, string>>;
  dbLiveAttribution: string;
  punctuality: string;
  onTimeShare: string;
  onTimeOfRan: string;
  aboutPunctuality: (threshold: number, sampled: boolean) => string;
  typicalDelay: string;
  oneInTen: string;
  typicalShort: string;
  p90Short: string;
  typicalColLabel: string;
  p90ColLabel: string;
  stationsHeading: string;
  sortStationsLabel: string;
  sortWorstFirst: string;
  sortRouteOrder: string;
  focusStationOnMap: (name: string) => string;
  stationTimetable: (name: string) => string;
  stationSwatchKey: string;
  noPunctuality: string;
  punctualityAttribution: string;
  band: Record<'punctual' | 'slight' | 'late' | 'severe' | 'cancelled', string>;
  punctualityWindow: (months: number, to: string) => string;
  punctualityRange: (from: string, to: string) => string;
  punctualityMetaLine: (range: string, n: number, sampled: boolean) => string;
  onTimeExplainer: (threshold: number) => string;
  onTimeZero: string;
  sampledNote: string;
  sampledDepartures: (n: number) => string;
  sampleCoverage: string;
  samplePunctuality: string;
  sampleOnTime: (threshold: number) => string;
  sampleMedianDelay: string;
  sampleP90Delay: string;
  samplePredictionCount: (predicted: number) => string;
  samplePredictionCoverage: (predicted: number, scheduled: number) => string;
  sampleAttribution: Record<'flixbus' | 'gtfs.de', string>;
  minutesLate: (n: string) => string;
  evidence: string;
  timetable: string;
  timetableLoading: string;
  timetableUnavailable: string;
  timetableEmpty: (ref: string, day: string) => string;
  timetableEmptyHint: string;
  timetableWeek: string;
  timetableDate: string;
  timetableToday: string;
  timetableEarlierWeek: string;
  timetableLaterWeek: string;
  timetableDirection: string;
  timetableTo: (ends: string) => string;
  timetableFrom: string;
  timetableDayList: (n: number) => string;
  timetableElapsed: (mins: number) => string;
  timetableEnds: (stop: string) => string;
  timetableElsewhere: (n: number, stop: string) => string;
  timetablePrevious: string;
  timetableNext: string;
  timetableDuration: (mins: number) => string;
  timetableTime: string;
  timetableStop: string;
  timetableLeg: string;
  timetableTotal: string;
  timetableLegHint: string;
  timetableTotalHint: string;
  timetableWait: (arrival: string, mins: number) => string;
  timetableSource: (stops: string, live: boolean) => string;
  planDisruption: (cause: string) => string;
  planDisruptionTag: string;
  planDisruptionCaveat: string;
  timetableDbSource: (stop: string) => string;
  trainDbSource: string;
  trainPosition: (basis: string) => string;
  timetableDiffer: (stop: string) => string;
  timetableCancelledAt: (stop: string) => string;
  timetableLate: (mins: number) => string;
  timetableOnTime: string;
  timetableExpected: string;
  disruptions: {
    show: string;
    count: (n: number) => string;
    none: string;
    loading: string;
    unavailable: string;
    updated: (time: string) => string;
    stale: (time: string) => string;
    unmapped: (n: number) => string;
    title: string;
    cause: Record<string, string>;
    effect: Record<DisruptionEffect, string>;
    mode: Record<DisruptionMode, string>;
    since: string;
    until: string;
    line: string;
    affectedLines: string;
    bypassHeading: string;
    bypassDistance: (detourKm: number, directKm: number) => string;
    bypassVia: (name: string) => string;
    message: string;
    attribution: string;
  };
  stationFacilities: {
    outageHeading: (n: number) => string;
    elevator: string;
    escalator: string;
    statusUnknown: string;
    allLiftsWorking: (n: number) => string;
    steplessYes: string;
    steplessPartial: string;
    steplessNo: string;
    bicycleParking: string;
    lockers: string;
    wifi: string;
  };
  stationFacilitiesAttribution: string;
  closures: string;
  showClosures: string;
  closureCount: (n: number) => string;
  noClosuresInView: string;
  closureEffect: Record<ClosureEffect, string>;
  closureDirection: Record<ClosureDirection, string>;
  closureLegendMajor: string;
  closureLegendMinor: string;
  closureWorks: string;
  closureLine: string;
  closureTrack: string;
  closureHours: string;
  closureAllDay: string;
  closureUntil: string;
  closureFrom: string;
  closureAtStation: string;
  closureHistory: string;
  closureSince: string;
  closureExtended: (n: number) => string;
  closureMovedLater: (from: string) => string;
  closureMovedEarlier: (from: string) => string;
  closureNoHistory: string;
  closureAsOf: (day: string) => string;
  closureAttribution: string;
  closureLegendSingle: string;
  closureLegendBands: string;
  closureSpan: (days: number) => string;
  closureLeft: (days: number) => string;
  closureEndsToday: string;
  closureThrough: (gone: number, total: number) => string;
  closureFirstEndTick: (date: string) => string;
  closureMoves: string;
  closureMoveLater: (was: string, now: string, days: number) => string;
  closureMoveEarlier: (was: string, now: string, days: number) => string;
  closureNetLater: (days: number) => string;
  closureMovesTruncated: string;
  closureOfficial: string;
  closureProjectSearch: string;
  closureProjectNote: string;
  closureRegister: string;
  coachAttribution: string;
  busAttribution: string;
  vbnAttribution: string;
  logoAttribution: string;
  buildStamp: (commit: string, when: string) => string;

  // --- journey planner ------------------------------------------------------
  tabPlan: string;
  planBack: string;
  planFrom: string;
  planTo: string;
  planSwap: string;
  planUseMap: string;
  planCurrentLocation: string;
  planLocating: string;
  planRecentTrips: string;
  planRecentPlaces: string;
  planRepeat: string;
  planClearRecents: string;
  planClearRecentsLabel: string;
  planPickMapPrompt: (which: 'from' | 'to') => string;
  planCancel: string;
  planMapPoint: string;
  planMapPointHint: string;
  planToday: string;
  planYesterday: string;
  planSearching: string;
  planNoPlaces: string;
  planWhen: string;
  planTimeMode: string;
  planOrigin: string;
  planDestination: string;
  planEditTrip: string;
  planEdit: string;
  planRefreshShort: string;
  planTryAgain: string;
  planRouteInstructions: string;
  planBikeSummary: (n: number) => string;
  planLeaveNow: string;
  planDepartShort: string;
  planArriveShort: string;
  planTimeNow: string;
  planConnections: string;
  planDepartAt: string;
  planArriveBy: string;
  planDate: string;
  planTime: string;
  planModes: string;
  planFare: string;
  planFareAny: string;
  planFareRegional: string;
  planFareTicket: string;
  planFareHelp: string;
  planFareCoverage: string;
  planChangeTicket: string;
  planBahnCard: string;
  planBahnCardOptions: {
    none: string;
    bc25: string;
    bc50: string;
    bc100: string;
  };
  planBahnCardShort: {
    none: string;
    bc25: string;
    bc50: string;
    bc100: string;
  };
  planBike: string;
  planBikeLabel: string;
  planBikeHint: string;
  planBikeOffSummary: string;
  planBikeActiveSummary: (n: number, carriage: boolean) => string;
  planBikeQuestion: string;
  planBikeNone: string;
  planBikeMinutes: (n: number) => string;
  planCarriage: string;
  planCarriageNote: string;
  planSubmit: string;
  planRefresh: string;
  planLoading: string;
  planFailure: (failure: PlanFailure) => string;
  planTimeSkipped: (clock: string, day: string) => string;
  planTimeRepeated: (clock: string, day: string, second: boolean) => string;
  planTimeGerman: string;
  planSavedExpired: string;
  planSearchNow: string;
  planMapChangeGone: string;
  planSharedUnavailable: string;
  planSharedEmpty: string;
  planNothing: string;
  planNeedBoth: string;
  planEarlier: string;
  planLater: string;
  planTransfers: (n: number) => string;
  planNoTransitChanges: string;
  planPriceCheckOperator: string;
  planRiding: (mins: string) => string;
  planWholeWayBike: string;
  planWholeWayWalk: string;
  planStops: (n: number) => string;
  planBikesCarried: string;
  planBikesUnknown: string;
  planReservation: string;
  planCancelled: string;
  planTrainCancelled: string;
  planDelayed: (mins: number) => string;
  planEarly: (mins: number) => string;
  planOnTime: string;
  planLeaves: (how: string) => string;
  planArrives: (how: string) => string;
  /** How late a train is expected, in our estimate and never as if it were DB's word. */
  planEstimated: (mins: number) => string;
  planEstimateLeaves: (how: string) => string;
  planEstimateArrives: (how: string) => string;
  planEstimate: (how: string) => string;
  planEstimateLikelyLate: (estimate: string) => string;
  planEstimateAbout: string;
  /** What it is, how far to trust it, and what it covers. */
  planEstimateNotes: string[];
  planEstimateLearned: (day: string) => string;
  planEstimateSource: string;
  planEstimateLater: string;
  planPlannedTimes: string;
  planPlannedSpoken: string;
  planExpectedSpoken: string;
  planWalk: string;
  planBikeLeg: string;
  planPlatform: (n: string) => string;
  platformUsual: (n: string) => string;
  planPlatformUnknown: string;
  planSamePlatform: string;
  planPlatformChanged: (was: string) => string;
  planChange: (n: number, station: string) => string;
  planChangeTime: (mins: number) => string;
  planChangeSpare: (mins: number, walk: number) => string;
  planChangeWas: (mins: number) => string;
  planChangeHere: string;
  planChangeCancelled: (line: string) => string;
  planWalkFor: (mins: number, distance: string) => string;
  planOnFoot: (distance: string) => string;
  planAlertGone: (n: number, arrives: string, line: string, leaves: string) => string;
  planAlertShort: (n: number, mins: number, walk: number) => string;
  planAlertCancelled: (line: string, station: string, time: string) => string;
  planFindLater: string;
  planFindOther: string;
  planUpdated: (mins: number) => string;
  planUpdate: string;
  planUpdateLabel: string;
  planUpdating: string;
  planUpdateFailed: string;
  planUpdateDone: string;
  planNowTag: string;
  planDoneTag: string;
  planUnderWay: string;
  planNow: {
    leave: (time: string) => string;
    walkTo: (place: string) => string;
    cycleTo: (place: string) => string;
    board: (line: string, time: string) => string;
    getOff: (place: string, time: string) => string;
    change: (line: string, time: string) => string;
    over: (time: string) => string;
    in: (minutes: string) => string;
    now: string;
    at: (place: string) => string;
    towards: (place: string) => string;
    by: (time: string) => string;
    thenBoard: (line: string, time: string) => string;
    thenChange: (line: string, time: string) => string;
    thenWalk: (place: string) => string;
    lastStop: string;
    walkFirst: (duration: string, place: string) => string;
    planned: string;
  };
  planShowLeg: (n: number | null, service: string) => string;
  planArrival: string;
  planDeparture: string;
  planTimeUnknown: string;
  planJourneyColours: string;
  planMapAlternative: (changes: number | null, dur: string) => string;
  planMapLeaves: (time: string) => string;
  planMapShow: (journey: string) => string;
  planMapChangeTime: (mins: number) => string;
  planMapPlatforms: (from: string, to: string) => string;
  planStart: string;
  planDTicketBadge: string;
  planDTicketNote: string;
  planDTicketAlso: string;
  planPriceFrom: (price: string) => string;
  planPricePartial: (price: string) => string;
  planPriceEstBadge: (price: string) => string;
  planPriceEst: (price: string, cardLabel: string) => string;
  planPriceEstFree: (cardLabel: string) => string;
  planPriceEstNote: string;
  planPriceCheck: string;
  planPriceCheckFlix: string;
  planBuyTicketBahn: string;
  planBuyTicketFlix: string;
  planTypicalDepartureDelay: string;
  planDelayExclusions: string;
  planDepartureDelay: (minutes: number, openEnded: boolean) => [string, string, string, string];
  planReliability: string;
  planReliabilityOnTime: (threshold: number) => string;
  planAllTransfersCatch: (pct: number) => string;
  planCatchIt: (pct: number) => string;
  planCatchRetimed: string;
  planRowCatch: (pcts: number[]) => string;
  planDirect: string;
  planToChange: (mins: number, station: string) => string;
  planToChangeEach: (mins: number[]) => string;
  planChangeGone: string;
  planChangeShort: (mins: number, walk: number, station: string, others: number) => string;
  planMapChangeShort: (mins: number, walk: number) => string;
  planCatchShort: string;
  planIfMissed: string;
  planMissedNone: string;
  planMissedNext: (line: string, time: string, platform: string | null) => string;
  planMissedArrives: (time: string, later: number) => string;
  planMissedChanges: (n: number) => string;
  planMissedFrom: (station: string, reach: string, bike: boolean) => string;
  planLegOnTime: (pct: number) => string;
  planUsually: (record: string) => string;
  planReliabilityNotToday: string;
  planReliabilityPartial: (scored: number, total: number) => string;
  planReliabilityUnavailable: string;
  planReliabilityAdjustedNote: string;
  planReliabilityCorridorNote: (combined: boolean) => string;
  planTimeOfDay: {
    night: string;
    morning: string;
    midday: string;
    afternoon: string;
    evening: string;
  };
  planDayOfWeek: readonly string[];
  planDirectionsFrom: string;
  planDirectionsTo: string;
  planSaveJourney: string;
  planSavedJourney: string;
  planSavedJourneys: string;
  planSavedCount: (n: number) => string;
  planSavedCheckLive: string;
  planSavedRemove: (label: string) => string;
  planSavedClearAll: string;
  planSavedNote: string;
  planAttribution: string;
}

/**
 * What Deutsche Bahn's numbered messages say. The feed only has the numbers;
 * their German texts are from the table in Travel::Status::DE::IRIS, which its
 * author checks against DB's own list:
 * https://github.com/derf/Travel-Status-DE-IRIS/blob/main/lib/Travel/Status/DE/IRIS/Result.pm
 * A number that is not here is not shown. Left out on purpose are the order of
 * the coaches (73-76, 80, 84) and how full the train is (97).
 *
 * The words at the end are the categories disruptions come with, as seen in the
 * feed. `URSACHE_UNSPEZIFIZIERT` is one too, and says nothing worth showing.
 */
const TRAIN_NOTES: Readonly<Record<string, string>> = {
  1: 'More information shortly',
  2: 'Police operation',
  3: 'Fire brigade on the line',
  4: 'Short-notice staff absence',
  5: 'Passenger receiving medical care',
  6: 'Emergency brake pulled',
  7: 'People on the track',
  8: 'Emergency doctor on the line',
  9: 'Effects of a strike',
  10: 'Animals on the line',
  11: 'Severe weather',
  12: 'Waiting for a delayed ferry',
  13: 'Passport and customs checks',
  14: 'Fault at the station',
  15: 'Vandalism',
  16: 'Wartime bomb being defused',
  17: 'Damaged bridge',
  18: 'Fallen tree on the line',
  19: 'Accident at a level crossing',
  20: 'Animals on the track',
  21: 'Waiting for connecting passengers',
  22: 'Disruption due to the weather',
  24: 'Delay abroad',
  25: 'Extra coaches being added',
  26: 'Coaches being detached',
  27: 'Fault on the bus',
  28: 'Objects on the line',
  29: 'Replacement buses running',
  30: 'Staff absence in the signal box',
  31: 'Engineering works',
  32: 'Longer stop at a station',
  33: 'Overhead line fault',
  34: 'Signal fault',
  35: 'Line closed',
  36: 'Technical fault on the train',
  37: 'Train unavailable at short notice',
  38: 'Track fault',
  39: 'Heavy traffic',
  40: 'Signal box fault',
  41: 'Level crossing fault',
  42: 'Temporary speed restriction',
  43: 'Delayed train ahead',
  44: 'Waiting for an oncoming train',
  45: 'Giving way to another train',
  46: 'Giving way to another train',
  47: 'Train made ready late',
  48: 'Delay from its previous run',
  49: 'Short-notice staff absence',
  50: 'Staff illness',
  51: 'Staff delayed on their previous train',
  52: 'Strike',
  53: 'Effects of severe weather',
  54: 'Fewer tracks available',
  55: 'Fault on another train',
  56: 'Battery being charged',
  57: 'Extra stop',
  58: 'Diversion',
  59: 'Snow and ice',
  60: 'Slower running due to the weather',
  61: 'Door fault',
  62: 'Fault on the train, now repaired',
  63: 'Technical inspection of the train',
  64: 'Points fault',
  65: 'Landslide',
  66: 'Flooding',
  67: 'Action by the authorities',
  68: 'Many passengers boarding',
  69: 'Train running at reduced speed',
  70: 'No Wi-Fi',
  71: 'Limited Wi-Fi',
  72: 'No on-board entertainment',
  77: 'No first class',
  78: 'Replacement buses running',
  79: 'No multi-purpose area',
  82: 'Several coaches missing',
  83: 'No boarding aid on the train',
  85: 'One coach missing',
  86: 'No seat reservations on this train',
  87: 'Some coaches without seat reservations',
  90: 'No food or drink on board',
  91: 'No bicycles carried',
  92: 'Bicycles may not be carried',
  93: 'No accessible facilities',
  94: 'Limited food and drink',
  95: 'No accessible toilet',
  96: 'Boarding not guaranteed',
  98: 'Other problems on the train',
  99: 'Operational delay',
  BAUARBEITEN: 'Engineering works',
  POLIZEIEINSATZ: 'Police operation',
  TECHNISCHES_PROBLEM_FAHRZEUG: 'Technical fault on a train',
  TECHNISCHES_PROBLEM_STRECKE: 'Technical fault on the line',
};

/** `2026-03-29` as `29 Mar 2026`. */
const dayMonthYear = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));

const STRINGS: Strings = {
  search: 'Station, line or address…',
  linesInView: 'Lines in view',
  noResults: 'No matching lines',
  noStations: 'No matching stations',
  noPlaces: 'No matching places',
  placesHeading: 'Places',
  searchingPlaces: 'Searching places…',
  placesUnavailable: 'Place search unavailable',
  searchGo: 'Go',
  searchGoTo: (name) => `Directions to ${name}`,
  stationsNearby: 'Stations in loaded map tiles',
  stationsNationwide: 'Stations nationwide',
  loadingStations: 'Searching stations…',
  stationSearchHint: 'No stops here. Pan or zoom in.',
  moreMatches: (n) => `Show ${n} more`,
  showFiltered: 'Enable and show',
  showLine: 'Show on map',
  lineInView: 'In map view',
  lineOutsideShort: 'Outside map view',
  centeredOnMap: 'Centered on map',
  locateFailed: 'Route location unavailable',
  retry: 'Retry',
  coverage: 'Punctuality available',
  sourcesAndInfo: 'Sources & info',
  dataSources: 'Data sources and licences',
  buildDetails: 'Build and network counts',
  delayBreakdown: 'Delay breakdown',
  possibleReasons: 'Possible reasons',
  anotherDay: 'Try another day above.',
  noTrainChanges: 'No train changes confirmed. Check timetable.',
  coverageUnknown: 'Punctuality data unavailable',
  stationScore: (threshold, period) =>
    `Under ${threshold} min late, excl. cancellations (${period}).`,
  stationShare: (pct) => `${pct}% on time`,
  noStationScore: 'No station record',
  scheduled: (n) => `${n.toLocaleString('en')} scheduled departures`,
  atLeast: (delay) => `at least ${delay}`,
  pastPlan: (effect) => `Past plan: ${effect}`,
  planExpired: 'Planned end date passed. Check DB InfraGO.',
  undatedPlan: 'Construction plan date unavailable',
  operatorOnly: (n) => `Only ${n} operator${n === 1 ? '' : 's'}`,
  planResults: (n) => `Show ${n} journey${n === 1 ? '' : 's'}`,
  modes: 'Modes',
  longdistance: 'Long-distance',
  regional: 'Regional',
  suburban: 'S-Bahn',
  subway: 'Metro',
  tram: 'Tram',
  bustrunk: 'Frequent bus',
  bus: 'Local bus',
  coach: 'Long-distance coach',
  operator: 'Operator',
  operators: 'Operators',
  allOperators: 'All operators',
  noOperatorsInView: 'No operators in view',
  station: 'Station',
  stations: 'Stations',
  lines: 'Lines nationwide',
  restrictionSymbols: 'Restriction symbols',
  close: 'Close',
  clearSelection: 'Clear selection',
  network: 'Network',
  stopSymbols: 'Stop symbols',
  noLinesInView: 'No lines in view',
  loadingLinesInView: 'Finding lines in view…',
  stopOne: 'Stop, one line',
  stopShared: 'Stop shared by several lines',
  stopSkipped: 'A line running through without stopping',
  resizePanel: 'Resize panel',
  resizeHint: 'Drag to resize, or all the way left to hide',
  resizeHintHidden: 'Drag right to show the panel',
  minimizePanel: 'Minimize',
  expandPanel: 'Expand panel',
  panelPeek: 'Map controls',
  sheetPlan: 'Journey planner',
  back: 'Back',
  filters: 'Map layers',
  allFilters: 'All modes & operators, works on',
  modesOff: (names) => `${names} off`,
  operatorsOff: (n) => `${n} operator${n === 1 ? '' : 's'} off`,
  operatorsAllOff: 'All operators off',
  closuresOff: 'Closures off',
  details: 'Details',
  lineDetails: 'Line details',
  loadingPunctuality: 'Loading punctuality…',
  punctualityInDetails: 'Punctuality in details',
  uicRef: 'UIC',
  stopRef: 'Stop ID',
  // Said instead of going quiet: a score file that failed to load is a fact
  // about the panel, and an empty section reads as "nothing to say".
  punctualityUnavailable: 'Punctuality unavailable. Check connection and retry.',
  fullscreen: 'Fullscreen',
  exitFullscreen: 'Exit fullscreen',
  locate: 'Show my location',
  locateDenied: 'Location access denied',
  locateError: 'Location unavailable',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  northUp: 'Reset bearing to north',
  lineCount: (n: number) => `${n} line${n === 1 ? '' : 's'}`,
  linesHere: (n: number) => `${n} lines here`,
  stationCount: (n: number) => `${n} stations`,
  loading: 'Loading map…',
  dataDate: 'Data as of',
  stationSections: 'Station information',
  stationDeparturesTab: 'Departures',
  stationLinesTab: 'Lines & punctuality',
  departureShareHere: (pct) => `${pct}% on time here`,
  departureShareLine: (pct) => `${pct}% on time, whole line`,
  estimatedShort: 'estimated',
  departureEstimateNote: (threshold) =>
    `Estimated: under ${threshold} min late in sampled live predictions, not a delay record.`,
  loadingDepartures: 'Loading departures…',
  departuresUnavailable: 'Departures unavailable right now',
  departuresNoLive: 'Timetable times only, no live data.',
  noDepartures: 'No departures found',
  cancelled: 'Cancelled',
  departureUnconfirmed: 'Departure unconfirmed',
  scheduledOnly: 'Scheduled time (no live data)',
  platform: (n: string) => `Pl. ${n}`,
  platformWas: (n) => `was ${n}`,
  trainNotes: TRAIN_NOTES,
  dbLiveAttribution: 'Live train data: <a href="https://www.bahn.de">Deutsche Bahn</a>',
  liveAttribution: 'Departures via <a href="https://transitous.org">Transitous</a>',
  punctuality: 'Punctuality',
  onTimeShare: 'On time',
  onTimeOfRan: 'of departures that ran',
  aboutPunctuality: (threshold, sampled) =>
    sampled ? `Under ${threshold} min, sampled (source)` : `Under ${threshold} min (source)`,
  // Median, not mean: on this distribution the mean is worse than the trip
  // about 70% of riders actually get.
  typicalDelay: 'Typical delay',
  oneInTen: '1 in 10 departures',
  typicalShort: 'Typical',
  p90Short: '1 in 10',
  typicalColLabel: 'Typical delay in minutes',
  p90ColLabel: '1 in 10 departures delay in minutes',
  band: {
    punctual: 'To the minute',
    slight: '1–5 min',
    late: '6–15 min',
    severe: '16 min or more',
    cancelled: 'Cancelled',
  },
  stationsHeading: 'By station',
  sortStationsLabel: 'Station order',
  sortWorstFirst: 'Worst first',
  sortRouteOrder: 'Route order',
  focusStationOnMap: (name) => `Show ${name} on map`,
  stationTimetable: (name) => `View timetable from ${name}`,
  stationSwatchKey: 'Swatch: green ≥95%, amber ~75%, red ≤50%',
  noPunctuality: 'No punctuality record for this line',
  punctualityAttribution:
    'Punctuality and delay estimates: <a href="https://huggingface.co/datasets/piebro/deutsche-bahn-data">Deutsche Bahn open data</a> (CC BY 4.0), long-distance lines: <a href="https://gtfs.de/">DELFI e.V. via gtfs.de</a> (CC BY 4.0), estimates: <a href="https://gtfs.de/de/realtime/">gtfs.de live data</a> (CC BY-SA 4.0) via <a href="https://mirror.traines.eu/">mirror.traines.eu</a>',
  punctualityWindow: (months, to) => `${months} month${months === 1 ? '' : 's'} to ${to}`,
  punctualityRange: (from, to) => (from === to ? to : `${from} – ${to}`),
  punctualityMetaLine: (range, n, sampled) =>
    `${range} (${n.toLocaleString('en')} ${sampled ? 'sampled' : 'scheduled'})`,
  onTimeExplainer: (threshold) => `Under ${threshold} min late, excluding cancellations.`,
  onTimeZero: 'On time (0 min)',
  sampledNote: 'Estimated from live predictions every 5th day.',
  sampledDepartures: (n) => `${n.toLocaleString('en')} sampled departures`,
  sampleCoverage: 'Short punctuality sample available',
  samplePunctuality: 'Punctuality sample',
  sampleOnTime: (threshold) => `under ${threshold} min late`,
  sampleMedianDelay: 'Median predicted delay',
  sampleP90Delay: '90th percentile predicted delay',
  samplePredictionCount: (predicted) => `${predicted.toLocaleString('en')} departure predictions`,
  samplePredictionCoverage: (predicted, scheduled) =>
    `${predicted.toLocaleString('en')} / ${scheduled.toLocaleString('en')} predicted (${(predicted / scheduled).toLocaleString('en', { style: 'percent', maximumFractionDigits: 1 })})`,
  sampleAttribution: {
    flixbus:
      'Archived predictions from <a href="https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1">FlixBus France</a> (ODbL) via <a href="https://mirror.traines.eu/flixbus-gtfs-rt/">mirror.traines.eu</a>.',
    'gtfs.de':
      'Archived predictions from <a href="https://gtfs.de/de/realtime/">gtfs.de</a> (CC BY-SA 4.0) via <a href="https://mirror.traines.eu/german-gtfs-rt/">mirror.traines.eu</a>.',
  },
  minutesLate: (n) => `${n} min late`,
  evidence: 'Line information',
  timetable: 'Timetable',
  timetableLoading: 'Loading timetable…',
  timetableUnavailable: 'Timetable unavailable',
  timetableEmpty: (ref, day) => `No ${ref} departures found for ${day}.`,
  // Both are ordinary, and the feed does not say which: claiming "does not
  // run" would be wrong for a line it files under another number.
  timetableEmptyHint: 'May not run this day, not published yet, or listed under another number.',
  timetableWeek: 'Day',
  timetableDate: 'Choose a date',
  timetableToday: 'Today',
  timetableEarlierWeek: 'Previous week',
  timetableLaterWeek: 'Next week',
  timetableDirection: 'Direction',
  timetableTo: (ends) => `To ${ends}`,
  timetableFrom: 'From',
  timetableDayList: (n) => (n === 1 ? '1 departure' : `All ${n} departures`),
  // Hours only once there are some, so a local line stays in plain minutes.
  timetableElapsed: (mins) =>
    mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')} h`,
  timetableEnds: (stop) => `to ${stop}`,
  timetableElsewhere: (n, stop) =>
    `${n} more this way ${n === 1 ? 'does' : 'do'} not leave from ${stop}.`,
  timetablePrevious: 'Earlier departure',
  timetableNext: 'Later departure',
  timetableDuration: (mins) => {
    const h = Math.floor(mins / 60);
    return h ? `${h} h ${String(mins % 60).padStart(2, '0')} min` : `${mins} min`;
  },
  timetableTime: 'Time',
  timetableStop: 'Stop',
  timetableLeg: 'Leg',
  timetableTotal: 'Total',
  timetableLegHint: 'Minutes since leaving the stop before',
  timetableTotalHint: 'Minutes since the first stop',
  timetableWait: (arrival, mins) => `arrives ${arrival}, waits ${mins} min`,
  timetableSource: (stops, live) =>
    live
      ? `Scheduled for ${stops}, with live delays within 3 h (Transitous).`
      : `Scheduled for ${stops}, no live delays (Transitous).`,
  planDisruption: (cause) => `Disruption on this route: ${cause}.`,
  planDisruptionTag: 'Disruption on the way',
  planDisruptionCaveat: 'This train may not be affected.',
  trainDbSource: 'Live data: Deutsche Bahn',
  trainPosition: (basis) => `Position: ${basis[0].toLowerCase()}${basis.slice(1)}`,
  timetableDbSource: (stop) => `Live at ${stop}: Deutsche Bahn.`,
  timetableDiffer: (stop) =>
    `Deutsche Bahn's live data for ${stop} differs from Transitous's for this train. Times at the other stops may be out of date.`,
  timetableCancelledAt: (stop) => `Cancelled at ${stop}`,
  timetableLate: (mins) => `${mins} min late`,
  timetableOnTime: 'On time',
  timetableExpected: 'expected',
  disruptions: {
    show: 'Current disruptions',
    count: (n) => `${n} disruption${n === 1 ? '' : 's'} in view`,
    none: 'No disruptions in this view',
    loading: 'Reading disruptions\u2026',
    unavailable: 'Disruptions unavailable right now',
    updated: (time) => `Disruptions read at ${time}`,
    stale: (time) => `Disruptions may be out of date: last read at ${time}`,
    unmapped: (n) => `${n} more without a location on the map`,
    title: 'Disruption',
    // DB's categories. Anything it adds later is shown as it arrives.
    cause: {
      'Störung am Fahrweg': 'Track fault',
      'Störung an Signalanlagen': 'Signal fault',
      'Gefährliches Ereignis': 'Dangerous incident',
      'Behördliche Maßnahme': 'Police or official action',
      'Unregelmäßigkeiten Bau': 'Construction overrun or irregularity',
      Fahrzeugstörung: 'Train fault',
      'Sonstige Unregelmäßigkeit': 'Other irregularity',
    },
    effect: {
      cancelled: 'Trains cancelled',
      'partly-cancelled': 'Some trains cancelled',
      diverted: 'Trains diverted',
      delayed: 'Longer journey times',
      held: 'Trains held back',
      'single-track': 'One track only',
      changed: 'Timetable changes',
      other: 'Restriction',
    },
    mode: { 'long-distance': 'long-distance', regional: 'regional', freight: 'freight' },
    since: 'Since',
    until: 'Expected until',
    line: 'Line',
    affectedLines: 'Likely affected lines',
    bypassHeading: 'Possible rail bypass',
    bypassDistance: (detourKm, directKm) =>
      `${detourKm.toFixed(1)} km rail bypass (normally ${directKm.toFixed(1)} km)`,
    bypassVia: (name) => `Plan via ${name}`,
    message: 'DB message (German)',
    attribution: 'Disruptions: <a href="https://strecken-info.de">DB InfraGO strecken.info</a>',
  },
  stationFacilities: {
    outageHeading: (n) =>
      n === 1 ? '1 lift or escalator out of service' : `${n} lifts or escalators out of service`,
    elevator: 'Lift',
    escalator: 'Escalator',
    statusUnknown: 'Status unknown',
    allLiftsWorking: (n) =>
      n === 1 ? '1 lift/escalator working' : `All ${n} lifts & escalators working`,
    steplessYes: 'Step-free access',
    steplessPartial: 'Partially step-free',
    steplessNo: 'Not step-free',
    bicycleParking: 'Bike parking',
    lockers: 'Lockers',
    wifi: 'Wi-Fi',
  },
  stationFacilitiesAttribution:
    'Station facilities: <a href="https://developers.deutschebahn.com/db-api-marketplace/">DB StaDa &amp; FaSta</a> (CC BY 4.0)',
  closures: 'Works and disruptions',
  showClosures: 'Closures and works',
  closureCount: (n) => `${n} in view`,
  noClosuresInView: 'None in this view',
  // What DB's `wirkung` means for someone trying to travel, rather than a
  // translation of the operational term.
  closureEffect: {
    closed: 'Line closed',
    'single-track': 'One track only',
    diverted: 'Timetable change',
    slower: 'Longer journey time',
    other: 'Restriction',
  },
  closureDirection: {
    both: 'Both directions',
    'with-km': 'One direction',
    'against-km': 'One direction',
  },
  closureLegendMajor: 'Line closed',
  closureLegendMinor: 'Other restriction (zoom 10+)',
  closureWorks: 'Works',
  closureLine: 'Line',
  closureTrack: 'Track',
  closureHours: 'Planned hours',
  closureAllDay: 'All day',
  closureUntil: 'Until',
  closureFrom: 'From',
  closureAtStation: 'At one station',
  closureHistory: 'History',
  closureSince: 'First recorded',
  closureExtended: (n) => `Rescheduled ${n} time${n === 1 ? '' : 's'}`,
  closureMovedLater: (from) => `Was to finish ${from}`,
  closureMovedEarlier: (from) => `Was to run until ${from}`,
  // Said plainly rather than left to be inferred: the log only knows what it
  // has watched, and it started the day the job first ran.
  closureNoHistory: 'No earlier history in our records',
  closureAsOf: (day) => `Construction plan as of ${day}`,
  closureAttribution:
    'Construction: <a href="https://strecken-info.de">DB InfraGO strecken.info</a>',
  closureLegendSingle: 'One track only (zoom 6+)',
  closureLegendBands: 'Thicker = longer (days, weeks, months)',
  closureSpan: (days) =>
    days < 14
      ? `${days} day${days === 1 ? '' : 's'}`
      : days < 70
        ? `${Math.round(days / 7)} weeks`
        : `${Math.round(days / 30.4)} months`,
  closureLeft: (days) =>
    days < 14
      ? `${days} day${days === 1 ? '' : 's'} left`
      : days < 70
        ? `${Math.round(days / 7)} weeks left`
        : `${Math.round(days / 30.4)} months left`,
  closureEndsToday: 'Last day',
  closureThrough: (gone, total) => `Day ${gone} of ${total}`,
  closureFirstEndTick: (date) => `Was to finish here, ${date}`,
  closureMoves: 'End date moved',
  // The date is the day *we noticed*, which is the only one the log can honestly
  // give: DB publishes the plan as it stands, never when it was changed.
  closureMoveLater: (was, now, days) =>
    `${was} → ${now}, ${days} day${days === 1 ? '' : 's'} later`,
  closureMoveEarlier: (was, now, days) =>
    `${was} → ${now}, ${days} day${days === 1 ? '' : 's'} earlier`,
  closureNetLater: (days) => `${days} day${days === 1 ? '' : 's'} longer than first planned`,
  closureMovesTruncated: 'Earlier changes not kept',
  closureOfficial: 'More sources',
  closureProjectSearch: 'Search DB construction projects',
  // Said rather than implied. DB publishes project pages, not possessions, and
  // its search matches the prose on them - so this is a lead, not a citation.
  closureProjectNote: 'DB InfraGO projects nearby (may include unrelated works).',
  closureRegister: 'DB InfraGO strecken.info',
  coachAttribution: 'Coach: <a href="https://global.flixbus.com">FlixMobility Tech GmbH</a>',
  busAttribution:
    'Local buses: <a href="https://gtfs.de/">DELFI e.V. via gtfs.de</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>), shapes <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> (ODbL 1.0)',
  vbnAttribution:
    'Tram delays: <a href="https://www.vbn.de/service/entwicklerinfos/open-data-und-open-service">VBN</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>; positions estimated by this map',
  // The marks are trademarks of the companies they name; the map shows them to
  // say who runs a line and claims nothing else by it.
  logoAttribution:
    'Operator marks: <a href="https://commons.wikimedia.org">Wikimedia Commons</a>, ' +
    'public domain, trademarks of their owners',
  // `commit` arrives as a link to the commit on GitHub, so this one is markup
  // rather than text. The date is dropped rather than left dangling after the
  // separator when the build has a commit but no readable date behind it.
  buildStamp: (commit, when) => (when ? `Build ${commit}, ${when}` : `Build ${commit}`),

  tabPlan: 'Plan',
  planBack: 'Explore map',
  planFrom: 'From',
  planTo: 'To',
  planSwap: 'Swap origin and destination',
  planUseMap: 'Pick on the map',
  planSearching: 'Searching…',
  planNoPlaces: 'No place of that name',
  planWhen: 'When',
  planTimeMode: 'Departure or arrival time mode',
  planOrigin: 'Origin',
  planDestination: 'Destination',
  planEditTrip: 'Edit trip',
  planEdit: 'Edit',
  planRefreshShort: 'Refresh',
  planTryAgain: 'Try again',
  planRouteInstructions: 'How to read the route',
  planBikeSummary: (n) => `Bike ${n} min each end`,
  planLeaveNow: 'Leave now',
  planDepartShort: 'Depart',
  planArriveShort: 'Arrive',
  planToday: 'Today',
  planTimeNow: 'Now',
  planConnections: 'Connections',
  planDepartAt: 'Depart at',
  planArriveBy: 'Arrive by',
  planDate: 'Date',
  planTime: 'Time',
  planModes: 'Travel by',
  planFare: 'Ticket',
  planFareAny: 'All services',
  planFareRegional: 'Regional trains only',
  planFareTicket: 'Deutschland-Ticket only',
  planFareHelp: 'What’s included?',
  planFareCoverage:
    '“Regional trains only” searches regional trains and S-Bahn. “Deutschland-Ticket only” also includes local buses, trams, subways and ferries.',
  planChangeTicket: 'Change ticket',
  planBahnCard: 'Discount card',
  planBahnCardOptions: {
    none: 'No BahnCard',
    bc25: 'BahnCard 25',
    bc50: 'BahnCard 50',
    bc100: 'BahnCard 100',
  },
  planBahnCardShort: {
    none: '',
    bc25: 'BC25',
    bc50: 'BC50',
    bc100: 'BC100',
  },
  planBike: 'Bike at each end',
  planBikeLabel: 'Bike',
  planBikeHint: 'Cycle to or from stations instead of only walking.',
  planBikeOffSummary: 'Off',
  planBikeActiveSummary: (n, carriage) => {
    const mins = n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`;
    return `Up to ${mins} each end${carriage ? ', on board' : ''}`;
  },
  // The control is named by what it decides, not by the parameter it sets.
  planBikeQuestion: 'Max cycling time at each end',
  planBikeNone: 'No bike',
  planBikeMinutes: (n) =>
    n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`,
  planCarriage: 'Take the bike on board',
  // Said plainly, because turning this on can empty the results for a reason
  // that is nothing to do with the journey - see docs/spike-transitous.md.
  planCarriageNote: 'Most timetables omit bike rules, so this filter hides many services.',
  planSubmit: 'Find routes',
  planRefresh: 'Refresh routes',
  planLoading: 'Finding routes…',
  planFailure: (failure) => {
    switch (failure.kind) {
      case 'offline':
        return 'You are offline. Reconnect, then try again.';
      case 'unreachable':
        return 'Could not reach the routing service. Check your connection, then try again.';
      case 'rate-limit':
        return 'Too many requests to the routing service. Wait a minute, then try again.';
      case 'out-of-range':
        return `No timetable for that time. Choose a date from ${dayMonthYear(failure.from)} to ${dayMonthYear(failure.to)}.`;
      case 'server':
        return 'The routing service has a problem. Try again in a few minutes.';
      case 'other':
        return 'The routing service could not answer. Try again, or change the trip.';
    }
  },
  planTimeSkipped: (clock, day) =>
    `${clock} does not exist on ${dayMonthYear(day)}: German clocks skip forward. Choose another time.`,
  planTimeRepeated: (clock, day, second) =>
    `${clock} comes twice on ${dayMonthYear(day)}, as German clocks go back. Using the ${
      second ? 'second (winter time)' : 'first (summer time)'
    }.`,
  planTimeGerman: 'German time',
  planSavedExpired: 'This journey is too old for the current timetable.',
  planSearchNow: 'Search from now',
  planMapChangeGone: 'leaves before you arrive',
  planSharedUnavailable: 'Could not verify shared journey. Current results shown.',
  planSharedEmpty: 'Could not verify shared journey. Try refreshing.',
  planNothing: 'No journeys found',
  planNeedBoth: 'Choose origin and destination',
  planEarlier: 'Earlier',
  planLater: 'Later',
  planTransfers: (n) => (n === 0 ? 'direct' : n === 1 ? '1 change' : `${n} changes`),
  planNoTransitChanges: 'No transit changes',
  planPriceCheckOperator: 'Check operator for fare',
  planRiding: (mins) => `${mins} riding`,
  planWholeWayBike: 'Cycle the whole way',
  planWholeWayWalk: 'Walk the whole way',
  planStops: (n) => (n === 1 ? '1 stop' : `${n} stops`),
  planBikesCarried: 'Bikes carried',
  // The honest reading of a field the API cannot distinguish from "no".
  planBikesUnknown: 'Bike carriage not published',
  planReservation: 'Booking required',
  planCancelled: 'Cancelled',
  planTrainCancelled: 'Train cancelled',
  planDelayed: (mins) => `${mins} min late`,
  planEarly: (mins) => `${mins} min early`,
  planOnTime: 'On time',
  planLeaves: (how) => `Leaves ${how}`,
  planArrives: (how) => `Arrives ${how}`,
  planEstimated: (mins) => (mins ? `about ${mins} min late` : 'about on time'),
  planEstimateLeaves: (how) => `leaves ${how}`,
  planEstimateArrives: (how) => `arrives ${how}`,
  planEstimate: (how) => `Our estimate: ${how}`,
  planEstimateLikelyLate: (estimate) => `Likely late. ${estimate}`,
  planEstimateAbout: 'About our delay estimate',
  planEstimateNotes: [
    'This is our own estimate. The times shown are Deutsche Bahn’s, so go by those: a train can make up time.',
    'We work it out from how late the train and those before it are running, and from a year of delays on its line. It is off by about 2 minutes on average, and about half the trains run later than we say.',
    'It covers regional and S-Bahn trains, from an hour to 5 minutes before they are due.',
  ],
  planEstimateLearned: (day) => `Delays up to ${dayMonthYear(day)}, from`,
  planEstimateSource: 'Deutsche Bahn open data (CC BY 4.0)',
  planEstimateLater: 'We estimate the delay of regional and S-Bahn trains from an hour ahead.',
  planPlannedTimes: 'planned times',
  planPlannedSpoken: 'planned ',
  planExpectedSpoken: ', now expected ',
  planWalk: 'Walk',
  planBikeLeg: 'Cycle',
  planPlatform: (n) => `Pl. ${n}`,
  platformUsual: (n) => `Usually pl. ${n}`,
  planPlatformUnknown: 'Platform not given',
  planSamePlatform: 'Same platform',
  planPlatformChanged: (was) => `Was Pl. ${was}`,
  planChange: (n, station) => `Change ${n}, ${station}`,
  planChangeTime: (mins) => `${mins} min to change`,
  planChangeSpare: (mins, walk) => {
    const spare = mins - walk;
    const left =
      spare === 0 ? 'no spare time' : spare < 0 ? `${-spare} min short` : `${spare} min spare`;
    return `${mins} min to change${walk ? `, ${walk} min walk` : ''}, ${left}`;
  },
  planChangeWas: (mins) => `Planned ${mins} min to change`,
  planChangeHere: 'Change here',
  planChangeCancelled: (line) => `${line} is cancelled`,
  planWalkFor: (mins, distance) => `Walk ${mins} min${distance ? `, ${distance}` : ''}`,
  planOnFoot: (distance) => `${distance} on foot`,
  planAlertGone: (n, arrives, line, leaves) =>
    `Change ${n} no longer works: you arrive ${arrives}, ${line} leaves ${leaves}.`,
  planAlertShort: (n, mins, walk) =>
    `Change ${n} may not work: ${mins} min to change, ${walk} min walk.`,
  planAlertCancelled: (line, station, time) => `${line} from ${station} at ${time} is cancelled.`,
  planFindLater: 'Find a later connection',
  planFindOther: 'Find another connection',
  planUpdated: (mins) => {
    if (mins < 1) return 'Updated just now';
    if (mins < 60) return `Updated ${mins} min ago`;
    const hours = Math.floor(mins / 60);
    return hours < 24
      ? `Updated ${hours} h ${mins % 60} min ago`
      : `Updated ${Math.floor(hours / 24)} d ago`;
  },
  planUpdate: 'Update',
  planUpdateLabel: 'Update live times',
  planUpdating: 'Updating…',
  planUpdateFailed: 'Could not update.',
  planUpdateDone: 'Live times updated',
  planNowTag: 'Now',
  planDoneTag: 'Done',
  planUnderWay: 'Under way',
  planNow: {
    leave: (time) => `Leave at ${time}`,
    walkTo: (place) => `Walk to ${place}`,
    cycleTo: (place) => `Cycle to ${place}`,
    board: (line, time) => `Board ${line} at ${time}`,
    getOff: (place, time) => `Get off at ${place}, ${time}`,
    change: (line, time) => `Change to ${line} at ${time}`,
    over: (time) => `Journey ended ${time}`,
    in: (minutes) => `In ${minutes}`,
    now: 'Now',
    at: (place) => `At ${place}`,
    towards: (place) => `Towards ${place}`,
    by: (time) => `By ${time}`,
    thenBoard: (line, time) => `Then ${line} at ${time}`,
    thenChange: (line, time) => `Then change to ${line} at ${time}`,
    thenWalk: (place) => `Then on to ${place}`,
    lastStop: 'Last stop of your journey',
    walkFirst: (duration, place) => `Walk ${duration} to ${place}`,
    planned: 'Planned time, no live data',
  },
  planShowLeg: (n, service) => `Show ${n === null ? service : `leg ${n}, ${service}`} on map`,
  planArrival: 'Arrive',
  planDeparture: 'Depart',
  planTimeUnknown: 'Time not published',
  planJourneyColours: 'Leg colours differ from line colours. Select a leg or change to inspect.',
  planMapAlternative: (changes, dur) =>
    changes === null
      ? dur
      : `${changes === 0 ? 'Direct' : changes === 1 ? '1 change' : `${changes} changes`}, ${dur}`,
  planMapLeaves: (time) => `leaves ${time}`,
  planMapShow: (journey) => `Show alternative journey: ${journey}`,
  planMapChangeTime: (mins) => `${mins} min`,
  planMapPlatforms: (from, to) => `Pl. ${from} to ${to}`,
  planStart: 'Start',
  planDTicketBadge: 'D-Ticket',
  planDTicketNote: 'Included in Deutschland-Ticket',
  planDTicketAlso: 'Also covered by Deutschland-Ticket',
  planPriceFrom: (price) => `From ${price}`,
  planPricePartial: (price) => `Partial fare ${price}`,
  planPriceEstBadge: (price) => `~${price}`,
  planPriceEst: (price, cardLabel) =>
    cardLabel ? `Est. ~${price} (${cardLabel})` : `Est. ~${price}`,
  planPriceEstFree: (cardLabel) => `€0 (${cardLabel})`,
  planPriceEstNote: 'DB Flexpreis estimate; check bahn.de for Sparpreis.',
  planPriceCheck: 'Live price on bahn.de',
  planPriceCheckFlix: 'Live price on FlixBus',
  planBuyTicketBahn: 'Buy ticket on bahn.de',
  planBuyTicketFlix: 'Buy ticket on FlixBus',
  planTypicalDepartureDelay: 'Typical departure delay',
  planDelayExclusions: 'Delay estimates exclude cancelled trains.',
  planDepartureDelay: (minutes, openEnded) => {
    if (minutes === 0) return ['At least ', '90%', ' of trains leave ', 'on time or early.'];
    const duration = `${minutes} minute${minutes === 1 ? '' : 's'}`;
    return openEnded
      ? ['At least ', '10%', ' of trains leave ', `${duration} late or more.`]
      : ['About ', '10%', ' of trains leave ', `at least ${duration} late.`];
  },
  planReliability: 'Connection reliability',
  planReliabilityOnTime: (threshold) => `chance of arriving on time (<${threshold} min)`,
  planAllTransfersCatch: (pct) => `Catching all connections: ${pct}%`,
  planCatchIt: (pct) => `${pct}% chance to catch it`,
  planCatchRetimed: 'Times have changed; no catch estimate',
  planRowCatch: (pcts) => `${pcts.map((p) => `${p}%`).join(' and ')} catch`,
  planDirect: 'Direct',
  planToChange: (mins, station) => `${mins} min to change at ${station}`,
  planToChangeEach: (mins) =>
    `${mins.slice(0, -1).join(', ')} and ${mins[mins.length - 1]} min to change`,
  planChangeGone: 'Onward service leaves before you arrive',
  planChangeShort: (mins, walk, station, others) =>
    `${mins} min to change at ${station}, but ${walk} min walk${others ? ` (+${others} more)` : ''}`,
  planMapChangeShort: (mins, walk) => `${mins} min, ${walk} min walk`,
  planCatchShort: 'A change is shorter than its walk; no catch estimate',
  planIfMissed: 'If you miss it',
  planMissedNone: 'No later connection found.',
  planMissedNext: (line, time, platform) => `${line} at ${time}${platform ? `, ${platform}` : ''}.`,
  planMissedArrives: (time, later) =>
    later > 0 ? `Arrives ${time}, ${later} min later.` : `Arrives ${time}, no later.`,
  planMissedFrom: (station, reach, bike) =>
    `From ${station}${reach ? `, ${reach} ${bike ? 'by bike' : 'on foot'}` : ''}.`,
  planMissedChanges: (n) => (n === 1 ? '1 change.' : `${n} changes.`),
  planLegOnTime: (pct) => `${pct}% on time`,
  planUsually: (record) => `usually ${record}`,
  planReliabilityNotToday: 'From past delay records. Today’s delay is not counted.',
  planReliabilityPartial: (scored, total) => `${scored} of ${total} legs scored`,
  planReliabilityUnavailable: 'No reliability data',
  planReliabilityAdjustedNote: 'Adjusted by time of day and weekday',
  planReliabilityCorridorNote: (combined) =>
    combined
      ? "Long-distance estimate combines lines serving both stations, not this train number's own record."
      : "Long-distance estimate uses the line serving both stations, not this train number's own record.",
  planTimeOfDay: {
    night: 'Night (00–05)',
    morning: 'Morning peak (06–09)',
    midday: 'Midday (10–14)',
    afternoon: 'Afternoon peak (15–19)',
    evening: 'Evening (20–23)',
  },
  planDayOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  planDirectionsFrom: 'From here',
  planDirectionsTo: 'To here',
  planCurrentLocation: 'Current location',
  planLocating: 'Finding your location…',
  planRecentTrips: 'Recent trips',
  planRecentPlaces: 'Recent places',
  planRepeat: 'Repeat',
  planClearRecents: 'Clear',
  planClearRecentsLabel: 'Clear recent trips and places',
  planPickMapPrompt: (which) =>
    which === 'from'
      ? 'Tap the map to choose the start point'
      : 'Tap the map to choose the destination',
  planCancel: 'Cancel',
  planMapPoint: 'Map point',
  planMapPointHint: 'Hold or right-click the map anywhere. Drag the pin to adjust.',
  planYesterday: 'Yesterday',
  planSaveJourney: 'Save journey',
  planSavedJourney: 'Saved',
  planSavedJourneys: 'Saved journeys',
  planSavedCount: (n) => `Saved journeys (${n})`,
  planSavedCheckLive: 'Check live',
  planSavedRemove: (label) => `Remove saved journey ${label}`,
  planSavedClearAll: 'Clear all',
  planSavedNote: 'Stored in this browser only.',
  planAttribution: 'Routing: <a href="https://transitous.org">Transitous</a>',
};

export const t = (): Strings => STRINGS;

/** Notes in words, without those that say nothing or the same as another. */
export function noteTexts(notes: readonly string[] = []): string[] {
  return [...new Set(notes.flatMap((note) => t().trainNotes[note] ?? []))];
}

/** UI strings. The interface is English; station and line names stay German. */

import type { ClosureDirection, ClosureEffect } from '../shared/closures.ts';
import type { DisruptionEffect, DisruptionMode } from '../shared/disruptions.ts';
import type { PlanFailure } from './plan-failure.ts';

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

const dbPunctualitySource =
  '<a href="https://huggingface.co/datasets/piebro/deutsche-bahn-data">Deutsche Bahn open data</a> (CC BY 4.0)';
const longDistanceSource = '<a href="https://gtfs.de/">DELFI e.V. via gtfs.de</a> (CC BY 4.0)';
const liveEstimatesSource =
  '<a href="https://gtfs.de/de/realtime/">gtfs.de live data</a> (CC BY-SA 4.0) via <a href="https://mirror.traines.eu/">mirror.traines.eu</a>';

const STRINGS = {
  search: 'Station, line or address…',
  linesInView: 'Lines in view',
  noResults: 'No matching lines',
  noStations: 'No matching stations',
  noPlaces: 'No matching places',
  placesHeading: 'Places',
  searchingPlaces: 'Searching places…',
  placesUnavailable: 'Place search unavailable',
  searchGoTo: (name: string) => `Directions to ${name}`,
  stationsNearby: 'Stations in loaded map tiles',
  stationsNationwide: 'Stations nationwide',
  loadingStations: 'Searching stations…',
  stationSearchHint: 'No stops here. Pan or zoom in.',
  moreMatches: (n: number) => `Show ${n} more`,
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
  stationScore: (threshold: number) => `Under ${threshold} min late, excl. cancellations.`,
  stationShare: (pct: number) => `${pct}% on time`,
  noStationScore: 'No station record',
  scheduled: (n: number) => `${n.toLocaleString('en')} scheduled departures`,
  atLeast: (delay: string) => `at least ${delay}`,
  pastPlan: (effect: string) => `Past plan: ${effect}`,
  planExpired: 'Planned end date passed. Check DB InfraGO.',
  undatedPlan: 'Construction plan date unavailable',
  operatorOnly: (n: number) => `Only ${n} operator${n === 1 ? '' : 's'}`,
  planResults: (n: number) => `Show ${n} journey${n === 1 ? '' : 's'}`,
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
  modesOff: (names: string) => `Off: ${names}`,
  operatorsOff: (n: number) => `${n} operator${n === 1 ? '' : 's'} off`,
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
  locate: 'Show my location',
  locateDenied: 'Location access denied',
  locateError: 'Location unavailable',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  northUp: 'Reset bearing to north',
  lineCount: (n: number) => `${n} line${n === 1 ? '' : 's'}`,
  linesHere: (n: number) => `${n} lines here`,
  clickToChooseLine: 'Click to choose a line',
  stationCount: (n: number) => `${n} stations`,
  loading: 'Loading map…',
  stationSections: 'Station information',
  stationDeparturesTab: 'Departures',
  stationLinesTab: 'Lines & punctuality',
  departureShareHere: (pct: number) => `${pct}% on time here`,
  departureShareLine: (pct: number) => `${pct}% on time, whole line`,
  estimatedShort: 'estimated',
  departureEstimateNote: (threshold: number) =>
    `Estimated: under ${threshold} min late in sampled live predictions, not a delay record.`,
  loadingDepartures: 'Loading departures…',
  departuresUnavailable: 'Departures unavailable right now',
  departuresNoLive: 'Timetable times only, no live data.',
  noDepartures: 'No departures found',
  cancelled: 'Cancelled',
  departureUnconfirmed: 'Departure unconfirmed',
  scheduledOnly: 'Scheduled time (no live data)',
  platform: (n: string) => `Pl. ${n}`,
  platformWas: (n: string) => `was ${n}`,
  trainNotes: TRAIN_NOTES,
  dbLiveAttribution: 'Live train data: <a href="https://www.bahn.de">Deutsche Bahn</a>',
  liveAttribution: 'Departures via <a href="https://transitous.org">Transitous</a>',
  punctuality: 'Punctuality',
  onTimeShare: 'On time',
  onTimeOfRan: 'of departures that ran',
  aboutPunctuality: (threshold: number, sampled: boolean) =>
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
  } satisfies Record<'punctual' | 'slight' | 'late' | 'severe' | 'cancelled', string>,
  stationsHeading: 'By station',
  sortStationsLabel: 'Station order',
  sortWorstFirst: 'Worst first',
  sortRouteOrder: 'Route order',
  focusStationOnMap: (name: string) => `Show ${name} on map`,
  stationTimetable: (name: string) => `View timetable from ${name}`,
  stationSwatchKey: 'Swatch: green ≥95%, amber ~75%, red ≤50%',
  noPunctuality: 'No punctuality record for this line',
  punctualityAttribution: `Punctuality and delay estimates: ${dbPunctualitySource}, long-distance lines: ${longDistanceSource}, estimates: ${liveEstimatesSource}`,
  punctualitySourceRows: [
    `Punctuality and delay estimates: ${dbPunctualitySource}`,
    `Long-distance lines: ${longDistanceSource}`,
    `Estimates from live predictions: ${liveEstimatesSource}`,
  ],
  punctualityWindow: (months: number, to: string) =>
    `${months} month${months === 1 ? '' : 's'} to ${to}`,
  punctualityRange: (from: string, to: string) => (from === to ? to : `${from} – ${to}`),
  punctualityMetaLine: (range: string, n: number, sampled: boolean) =>
    `${range} (${n.toLocaleString('en')} ${sampled ? 'sampled' : 'scheduled'})`,
  onTimeExplainer: (threshold: number) => `Under ${threshold} min late, excluding cancellations.`,
  onTimeZero: 'On time (0 min)',
  sampledNote: 'Estimated from live predictions every 5th day.',
  sampledDepartures: (n: number) => `${n.toLocaleString('en')} sampled departures`,
  sampleCoverage: 'Short punctuality sample available',
  samplePunctuality: 'Punctuality sample',
  sampleOnTime: (threshold: number) => `under ${threshold} min late`,
  sampleMedianDelay: 'Median predicted delay',
  sampleP90Delay: '90th percentile predicted delay',
  samplePredictionCount: (predicted: number) =>
    `${predicted.toLocaleString('en')} departure predictions`,
  samplePredictionCoverage: (predicted: number, scheduled: number) =>
    `${predicted.toLocaleString('en')} / ${scheduled.toLocaleString('en')} predicted (${(predicted / scheduled).toLocaleString('en', { style: 'percent', maximumFractionDigits: 1 })})`,
  sampleAttribution: {
    flixbus:
      'Archived predictions from <a href="https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1">FlixBus France</a> (ODbL) via <a href="https://mirror.traines.eu/flixbus-gtfs-rt/">mirror.traines.eu</a>.',
    'gtfs.de':
      'Archived predictions from <a href="https://gtfs.de/de/realtime/">gtfs.de</a> (CC BY-SA 4.0) via <a href="https://mirror.traines.eu/german-gtfs-rt/">mirror.traines.eu</a>.',
  } satisfies Record<'flixbus' | 'gtfs.de', string>,
  minutesLate: (n: string) => `${n} min late`,
  evidence: 'Line information',
  timetable: 'Timetable',
  timetableLoading: 'Loading timetable…',
  timetableUnavailable: 'Timetable unavailable',
  timetableEmpty: (ref: string, day: string) => `No ${ref} departures found for ${day}.`,
  // Both are ordinary, and the feed does not say which: claiming "does not
  // run" would be wrong for a line it files under another number.
  timetableEmptyHint: 'May not run this day, not published yet, or listed under another number.',
  timetableWeek: 'Day',
  timetableDate: 'Choose a date',
  timetableToday: 'Today',
  timetableEarlierWeek: 'Previous week',
  timetableLaterWeek: 'Next week',
  timetableDirection: 'Direction',
  timetableTo: (ends: string) => `To ${ends}`,
  timetableFrom: 'From',
  timetableDayList: (n: number) => (n === 1 ? '1 departure' : `All ${n} departures`),
  // Hours only once there are some, so a local line stays in plain minutes.
  timetableElapsed: (mins: number) =>
    mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')} h`,
  timetableEnds: (stop: string) => `to ${stop}`,
  timetableElsewhere: (n: number, stop: string) =>
    `${n} more this way ${n === 1 ? 'does' : 'do'} not leave from ${stop}.`,
  timetablePrevious: 'Earlier departure',
  timetableNext: 'Later departure',
  timetableDuration: (mins: number) => {
    const h = Math.floor(mins / 60);
    return h ? `${h} h ${String(mins % 60).padStart(2, '0')} min` : `${mins} min`;
  },
  timetableTime: 'Time',
  timetableStop: 'Stop',
  timetableLeg: 'Leg',
  timetableTotal: 'Total',
  timetableLegHint: 'Minutes since leaving the stop before',
  timetableTotalHint: 'Minutes since the first stop',
  timetableWait: (arrival: string, mins: number) => `arrives ${arrival}, waits ${mins} min`,
  timetableSource: (stops: string, live: boolean) =>
    live
      ? `Scheduled for ${stops}, with live delays within 3 h (Transitous).`
      : `Scheduled for ${stops}, no live delays (Transitous).`,
  planDisruption: (cause: string) => `Disruption on this route: ${cause}.`,
  planDisruptionTag: 'Disruption on the way',
  planDisruptionCaveat: 'This train may not be affected.',
  trainDbSource: 'Live data: Deutsche Bahn',
  trainPosition: (basis: string) => `Position: ${basis[0].toLowerCase()}${basis.slice(1)}`,
  trainReportedPosition: (age: string) => `Position: reported by Deutsche Bahn ${age} ago`,
  timetableDbSource: (stop: string) => `Live at ${stop}: Deutsche Bahn.`,
  timetableDiffer: (stop: string) =>
    `Deutsche Bahn's live data for ${stop} differs from Transitous's for this train. Times at the other stops may be out of date.`,
  timetableCancelledAt: (stop: string) => `Cancelled at ${stop}`,
  timetableLate: (mins: number) => `${mins} min late`,
  timetableOnTime: 'On time',
  timetableExpected: 'expected',
  disruptions: {
    show: 'Current disruptions',
    count: (n: number) => `${n} disruption${n === 1 ? '' : 's'} in view`,
    none: 'No disruptions in this view',
    loading: 'Reading disruptions\u2026',
    unavailable: 'Disruptions unavailable right now',
    updated: (time: string) => `Disruptions read at ${time}`,
    stale: (time: string) => `Disruptions may be out of date: last read at ${time}`,
    unmapped: (n: number) => `${n} more without a location on the map`,
    title: 'Disruption',
    // DB's categories. Anything it adds later is shown as it arrives.
    cause: {
      'Störung am Fahrweg': 'Track fault',
      'Störung an Oberleitungsanlagen': 'Overhead line fault',
      'Störung an Signalanlagen': 'Signal fault',
      'Gefährliches Ereignis': 'Dangerous incident',
      'Behördliche Maßnahme': 'Police or official action',
      'Unregelmäßigkeiten Bau': 'Construction overrun or irregularity',
      Fahrzeugstörung: 'Train fault',
      'Sonstige Unregelmäßigkeit': 'Other irregularity',
    } as Record<string, string>,
    effect: {
      cancelled: 'Trains cancelled',
      'partly-cancelled': 'Some trains cancelled',
      diverted: 'Trains diverted',
      delayed: 'Longer journey times',
      held: 'Trains held back',
      'single-track': 'One track only',
      changed: 'Timetable changes',
      other: 'Restriction',
    } satisfies Record<DisruptionEffect, string>,
    mode: {
      'long-distance': 'Long-distance',
      regional: 'Regional',
      freight: 'Freight',
    } satisfies Record<DisruptionMode, string>,
    since: 'Since',
    until: 'Expected until',
    infrastructure: 'Infrastructure details',
    routeNumbers: (numbers: string) => `Infrastructure routes ${numbers}`,
    affectedLines: 'Likely affected lines',
    bypassHeading: 'Possible rail bypass',
    bypassDistance: (detourKm: number, directKm: number) =>
      `${detourKm.toFixed(1)} km rail bypass (normally ${directKm.toFixed(1)} km)`,
    bypassVia: (name: string) => `Plan via ${name}`,
    message: 'DB message (German)',
    attribution: 'Disruptions: <a href="https://strecken-info.de">DB InfraGO strecken.info</a>',
  },
  stationFacilities: {
    outageHeading: (n: number) =>
      n === 1 ? '1 lift or escalator out of service' : `${n} lifts or escalators out of service`,
    elevator: 'Lift',
    escalator: 'Escalator',
    equipmentStatus: 'Lift and escalator status',
    outOfService: 'Out of service',
    statusUnknown: 'Status unknown',
    allLiftsWorking: (n: number) =>
      n === 1 ? '1 lift/escalator working' : `All ${n} lifts & escalators working`,
    steplessYes: 'Step-free access',
    steplessPartial: 'Partially step-free',
    steplessNo: 'Not step-free',
    bicycleParking: 'Bike parking',
    lockers: 'Lockers',
    wifi: 'Wi-Fi',
  },
  stationFacilitiesAttribution:
    'Station facilities: <a href="https://github.com/dbinfrago/openstation-docs">DB InfraGO OpenStation</a> (CC0)',
  closures: 'Works and disruptions',
  showClosures: 'Closures and works',
  closureCount: (n: number) => `${n} in view`,
  noClosuresInView: 'None in this view',
  // What DB's `wirkung` means for someone trying to travel, rather than a
  // translation of the operational term.
  closureEffect: {
    closed: 'Line closed',
    'single-track': 'One track only',
    diverted: 'Timetable change',
    slower: 'Longer journey time',
    other: 'Restriction',
  } satisfies Record<ClosureEffect, string>,
  closureDirection: {
    both: 'Both directions',
    'with-km': 'One direction',
    'against-km': 'One direction',
  } satisfies Record<ClosureDirection, string>,
  closureLegendMajor: 'Line closed',
  closureLegendMinor: 'Other restriction (zoom 10+)',
  closureWorks: 'Works',
  closureLine: 'Line',
  closureTrack: 'Track',
  closureHours: 'Planned hours',
  closureAllDay: 'All day',
  closureUntil: 'Until',
  closureFrom: 'From',
  closureHistory: 'History',
  closureSince: 'First recorded',
  closureExtended: (n: number) => `Rescheduled ${n} time${n === 1 ? '' : 's'}`,
  closureMovedLater: (from: string) => `Was to finish ${from}`,
  closureMovedEarlier: (from: string) => `Was to run until ${from}`,
  // Said plainly rather than left to be inferred: the log only knows what it
  // has watched, and it started the day the job first ran.
  closureNoHistory: 'No earlier history in our records',
  closureAsOf: (day: string) => `Construction plan as of ${day}`,
  closureAttribution:
    'Construction: <a href="https://strecken-info.de">DB InfraGO strecken.info</a>',
  closureLegendSingle: 'One track only (zoom 6+)',
  closureLegendBands: 'Thicker = longer (days, weeks, months)',
  closureSpan: (days: number) =>
    days < 14
      ? `${days} day${days === 1 ? '' : 's'}`
      : days < 70
        ? `${Math.round(days / 7)} weeks`
        : `${Math.round(days / 30.4)} months`,
  closureLeft: (days: number) =>
    days < 14
      ? `${days} day${days === 1 ? '' : 's'} left`
      : days < 70
        ? `${Math.round(days / 7)} weeks left`
        : `${Math.round(days / 30.4)} months left`,
  closureEndsToday: 'Last day',
  closureThrough: (gone: number, total: number) => `Day ${gone} of ${total}`,
  closureFirstEndTick: (date: string) => `Was to finish here, ${date}`,
  closureMoves: 'End date moved',
  // The date is the day *we noticed*, which is the only one the log can honestly
  // give: DB publishes the plan as it stands, never when it was changed.
  closureMoveLater: (was: string, now: string, days: number) =>
    `${was} → ${now}, ${days} day${days === 1 ? '' : 's'} later`,
  closureMoveEarlier: (was: string, now: string, days: number) =>
    `${was} → ${now}, ${days} day${days === 1 ? '' : 's'} earlier`,
  closureNetLater: (days: number) =>
    `${days} day${days === 1 ? '' : 's'} longer than first planned`,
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
  buildStamp: (commit: string, when: string) =>
    when ? `Build ${commit}, ${when}` : `Build ${commit}`,

  planBack: 'Explore map',
  planFrom: 'From',
  planTo: 'To',
  planSwap: 'Swap origin and destination',
  planUseMap: 'Pick on the map',
  planSearching: 'Searching…',
  planNoPlaces: 'No place of that name',
  planTimeMode: 'Departure or arrival time mode',
  planOrigin: 'Origin',
  planDestination: 'Destination',
  planEditTrip: 'Edit trip',
  planEdit: 'Edit',
  planTryAgain: 'Try again',
  planRouteInstructions: 'How to read the route',
  planBikeSummary: (n: number) => `Bike up to ${n} min to or from transit`,
  planLeaveNow: 'Leave now',
  planDepartShort: 'Depart',
  planArriveShort: 'Arrive',
  planToday: 'Today',
  planTimeNow: 'Now',
  planConnections: 'Public transport',
  planTravelMode: 'Travel mode',
  planTravelModes: { transit: 'Transit', bike: 'Bike', walk: 'Walk', compare: 'Compare' },
  planBikeRoute: 'Cycling route',
  planWalkingRoute: 'Walking route',
  planNoTransitRoutes: 'No public transport routes found.',
  planStreetRoutes: 'Walk and cycle',
  planOnMap: 'On map',
  planNoWalkRoute: 'No walking route found.',
  planNoBikeRoute: 'No cycling route found.',
  planNoStreetRoutes: 'No walking or cycling route found.',
  planRefreshedJourneyUnavailable:
    'Your selected route is no longer available. Choose another route.',
  planRefreshedJourneyEmpty: 'Your selected route is no longer available.',
  planStreetDepart: (time: string) => `Leave ${time}`,
  planStreetArrive: (time: string) => `Arrive ${time}`,
  planStreetArriveAround: (time: string) => `Arrive around ${time}`,
  planViewTripStops: 'View trip stops',
  planBackToConnection: 'Back to connection',
  planTripLegs: 'Connection legs',
  planTripLeg: (number: number, service: string) => `Leg ${number}, ${service}`,
  planTripStopsLoading: 'Loading the full stop list…',
  planTripStopsUnavailable: 'Full stop list unavailable. Showing the stops in your connection.',
  planTripStopsBefore: 'Stops before boarding',
  planTripStopsAfter: 'Stops after getting off',
  planTripBoard: 'Board here',
  planTripBoardingStop: 'Boarding stop',
  planTripAlightingStop: 'Alighting stop',
  planTripGetOff: 'Get off here',
  planTripChange: 'Get off here to change',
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
  planBikeLabel: 'Bike to or from transit',
  planBikeHint: 'Set how long you can cycle to a stop or from a stop to your destination.',
  planBikeOffSummary: 'Walk only',
  planBikeActiveSummary: (n: number, carriage: boolean) => {
    const mins = n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`;
    return `Up to ${mins} each end${carriage ? ', on board' : ''}`;
  },
  // The control is named by what it decides, not by the parameter it sets.
  planBikeQuestion: 'Max cycling time at each end',
  planBikeNone: 'Walk to or from transit',
  planBikeMinutes: (n: number) =>
    n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`,
  planCarriage: 'Take the bike on board',
  // Said plainly, because turning this on can empty the results for a reason
  // that is nothing to do with the journey - see docs/spike-transitous.md.
  planCarriageNote: 'Most timetables omit bike rules, so this filter hides many services.',
  planSubmit: 'Find routes',
  planRefresh: 'Refresh routes',
  planRefreshShort: 'Refresh',
  planLoading: 'Finding routes…',
  planFailure: (failure: PlanFailure) => {
    switch (failure.kind) {
      case 'offline':
        return 'You are offline. Reconnect, then try again.';
      case 'unreachable':
        return 'Could not reach the routing service. Check your connection, then try again.';
      case 'rate-limit':
        return 'Too many requests to the routing service. Wait a minute, then try again.';
      case 'out-of-range':
        return `No timetable for that time. Choose a date from ${dayMonthYear(failure.from)} to ${dayMonthYear(failure.to)}.`;
      case 'too-far':
        return `Bike routes are limited to ${failure.maxDistanceKm ?? 150} km. Try a shorter distance or combine with transit.`;
      case 'out-of-coverage':
        return failure.missingTiles?.length
          ? `Bike routing tiles missing for this area (${failure.missingTiles.join(', ')}).`
          : 'Bike routing is not available for this area yet.';
      case 'timeout':
        return 'Bike route calculation took too long. Try a shorter trip or fewer avoidances.';
      case 'server':
        return 'The routing service has a problem. Try again in a few minutes.';
      case 'other':
        return 'The routing service could not answer. Try again, or change the trip.';
    }
  },
  planBikeStyle: 'Cycling style',
  planBikePresets: {
    commute: 'Commute',
    shortest: 'Shortest',
    road: 'Road',
    gravel: 'Gravel',
  } satisfies Record<'commute' | 'shortest' | 'road' | 'gravel', string>,
  planBikeCustomize: 'Customize',
  planBikeSurface: 'Surface',
  planBikeSurfaces: {
    paved: 'Paved',
    mixed: 'Mixed',
    gravel: 'Gravel',
  } satisfies Record<'paved' | 'mixed' | 'gravel', string>,
  planBikeRoutes: 'Bike routes',
  planBikeRoutePrefs: {
    ignore: 'Ignore',
    prefer: 'Prefer',
    stick: 'Stick',
  } satisfies Record<'ignore' | 'prefer' | 'stick', string>,
  planBikeAvoidSignals: 'Avoid traffic lights & stops',
  planBikeAvoidHills: 'Avoid steep hills',
  planBikeAvoidSignalsShort: 'Avoid signals',
  planBikeAvoidHillsShort: 'Avoid hills',
  planBikeElevation: (ascentM: number, descentM: number) => `↗ ${ascentM} m · ↘ ${descentM} m`,
  planBikeAscentShort: (ascentM: number) => `↗ ${ascentM} m`,
  planBikeSurfacePaved: (pct: number) => `${pct}% paved`,
  planBikeSurfaceCompacted: (pct: number) => `${pct}% compacted`,
  planBikeSurfaceUnpaved: (pct: number) => `${pct}% unpaved`,
  planBikeSurfaceUnknown: (pct: number) => `${pct}% other`,
  planBikeRouteShare: (pct: number) => `${pct}% cycleways & signed bike routes`,
  planBikeSignalCount: (n: number) =>
    n === 1 ? '1 traffic light or stop' : `${n} traffic lights & stops`,
  planBikeAttribution:
    'Bike routing by <a href="https://brouter.de">BRouter</a> (MIT) using © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL)',
  planTimeSkipped: (clock: string, day: string) =>
    `${clock} does not exist on ${dayMonthYear(day)}: German clocks skip forward. Choose another time.`,
  planTimeRepeated: (clock: string, day: string, second: boolean) =>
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
  planTransfers: (n: number) => (n === 0 ? 'direct' : n === 1 ? '1 change' : `${n} changes`),
  planNoTransitChanges: 'No transit changes',
  planPriceCheckOperator: 'Check operator for fare',
  planRiding: (mins: string) => `${mins} riding`,
  planWholeWayBike: 'Cycle the whole way',
  planWholeWayWalk: 'Walk the whole way',
  planStops: (n: number) => (n === 1 ? '1 stop' : `${n} stops`),
  planBoarding: 'Boarding details',
  planBoardingBikes: 'Bikes',
  planBoardingWheelchair: 'Wheelchair',
  planBoardingConditions: 'Conditions',
  planBoardingEquipment: 'Equipment',
  planBoardingNotPublished: 'Not published',
  planBoardingDetails: 'Details',
  planBoardingCarried: 'Carried',
  planBoardingNotCarried: 'Not carried',
  planBoardingAccessible: 'Accessible',
  planBoardingConflict: 'Sources disagree',
  planBoardingConflictBikes: 'One source says no bikes',
  planBoardingConflictBikesMayNot: 'One source says bikes may not be carried',
  planBoardingCheck: 'Check on bahn.de',
  planBikesCarried: 'Bikes carried',
  // The honest reading of a field the API cannot distinguish from "no".
  planBikesUnknown: 'Bike carriage not published',
  planReservation: 'Reservation may be required',
  planReservationNotRequired: 'Reservation not required',
  planReservationUnknown: 'Reservation status not published',
  planCancelled: 'Cancelled',
  planTrainCancelled: 'Train cancelled',
  planDelayed: (mins: number) => `${mins} min late`,
  planEarly: (mins: number) => `${mins} min early`,
  planOnTime: 'On time',
  planLeaves: (how: string) => `Leaves ${how}`,
  planArrives: (how: string) => `Arrives ${how}`,
  planEstimated: (mins: number) => (mins ? `about ${mins} min late` : 'about on time'),
  planEstimateLeaves: (how: string) => `leaves ${how}`,
  planEstimateArrives: (how: string) => `arrives ${how}`,
  planEstimate: (how: string) => `Our estimate: ${how}`,
  planEstimateLikelyLate: (estimate: string) => `Likely late. ${estimate}`,
  planEstimateAbout: 'About our delay estimate',
  planEstimateNotes: [
    'This is our own estimate. The times shown are Deutsche Bahn’s, so go by those: a train can make up time.',
    'We work it out from how late the train and those before it are running, and from a year of delays on its line. It is off by about 2 minutes on average, and about half the trains run later than we say.',
    'It covers regional and S-Bahn trains, from an hour to 5 minutes before they are due.',
  ],
  planEstimateLearned: (day: string) => `Delays up to ${dayMonthYear(day)}, from`,
  planEstimateSource: 'Deutsche Bahn open data (CC BY 4.0)',
  planEstimateLater: 'We estimate the delay of regional and S-Bahn trains from an hour ahead.',
  planPlannedTimes: 'planned times',
  planPlannedSpoken: 'planned ',
  planExpectedSpoken: ', now expected ',
  planWalk: 'Walk',
  planBikeLeg: 'Cycle',
  planPlatform: (n: string) => `Pl. ${n}`,
  platformUsual: (n: string) => `Usually pl. ${n}`,
  planPlatformUnknown: 'Platform not given',
  planSamePlatform: 'Same platform',
  planPlatformChanged: (was: string) => `Was Pl. ${was}`,
  planChange: (n: number, station: string) => `Change ${n}, ${station}`,
  planChangeTime: (mins: number) => `${mins} min to change`,
  planChangeSpare: (mins: number, walk: number) => {
    const spare = mins - walk;
    const left =
      spare === 0 ? 'no spare time' : spare < 0 ? `${-spare} min short` : `${spare} min spare`;
    return `${mins} min to change${walk ? `, ${walk} min walk` : ''}, ${left}`;
  },
  planChangeWas: (mins: number) => `Planned ${mins} min to change`,
  planChangeHere: 'Change here',
  planChangeCancelled: (line: string) => `${line} is cancelled`,
  planWalkFor: (mins: number, distance: string) =>
    `Walk ${mins} min${distance ? `, ${distance}` : ''}`,
  planOnFoot: (distance: string) => `${distance} on foot`,
  planAlertGone: (n: number, arrives: string, line: string, leaves: string) =>
    `Change ${n} no longer works: you arrive ${arrives}, ${line} leaves ${leaves}.`,
  planAlertShort: (n: number, mins: number, walk: number) =>
    `Change ${n} may not work: ${mins} min to change, ${walk} min walk.`,
  planAlertCancelled: (line: string, station: string, time: string) =>
    `${line} from ${station} at ${time} is cancelled.`,
  planFindLater: 'Find a later connection',
  planFindOther: 'Find another connection',
  planUpdated: (mins: number) => {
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
    leave: (time: string) => `Leave at ${time}`,
    walkTo: (place: string) => `Walk to ${place}`,
    cycleTo: (place: string) => `Cycle to ${place}`,
    board: (line: string, time: string) => `Board ${line} at ${time}`,
    getOff: (place: string, time: string) => `Get off at ${place}, ${time}`,
    change: (line: string, time: string) => `Change to ${line} at ${time}`,
    over: (time: string) => `Journey ended ${time}`,
    in: (minutes: string) => `In ${minutes}`,
    now: 'Now',
    at: (place: string) => `At ${place}`,
    towards: (place: string) => `Towards ${place}`,
    by: (time: string) => `By ${time}`,
    thenBoard: (line: string, time: string) => `Then ${line} at ${time}`,
    thenChange: (line: string, time: string) => `Then change to ${line} at ${time}`,
    thenWalk: (place: string) => `Then on to ${place}`,
    lastStop: 'Last stop of your journey',
    walkFirst: (duration: string, place: string) => `Walk ${duration} to ${place}`,
    planned: 'Planned time, no live data',
  },
  planShowLeg: (n: number | null, service: string) =>
    `Show ${n === null ? service : `leg ${n}, ${service}`} on map`,
  planArrival: 'Arrive',
  planDeparture: 'Depart',
  planTimeUnknown: 'Time not published',
  planJourneyColours: 'Leg colours differ from line colours. Select a leg or change to inspect.',
  planMapAlternative: (changes: number | null, dur: string) =>
    changes === null
      ? dur
      : `${changes === 0 ? 'Direct' : changes === 1 ? '1 change' : `${changes} changes`}, ${dur}`,
  planMapLeaves: (time: string) => `leaves ${time}`,
  planMapShow: (journey: string) => `Show alternative journey: ${journey}`,
  planMapChangeTime: (mins: number) => `${mins} min`,
  planMapPlatforms: (from: string, to: string) => `Pl. ${from} to ${to}`,
  planDTicketBadge: 'D-Ticket',
  planDTicketNote: 'Included in Deutschland-Ticket',
  planDTicketAlso: 'Also covered by Deutschland-Ticket',
  planPriceFrom: (price: string) => `From ${price}`,
  planPricePartial: (price: string) => `Partial fare ${price}`,
  planPriceEstBadge: (price: string) => `~${price}`,
  planPriceEst: (price: string, cardLabel: string) =>
    cardLabel ? `Est. ~${price} (${cardLabel})` : `Est. ~${price}`,
  planPriceEstFree: (cardLabel: string) => `€0 (${cardLabel})`,
  planPriceEstNote: 'DB Flexpreis estimate; check bahn.de for Sparpreis.',
  planPriceCheck: 'Live price on bahn.de',
  planPriceCheckFlix: 'Live price on FlixBus',
  planBuyTicketBahn: 'Buy ticket on bahn.de',
  planFareComparisonLoading: 'Checking DB fares…',
  planFareComparisonTimetable: 'Checking the timetable…',
  planFareComparisonDetails: 'Compare tickets',
  planFareComparisonExact: 'Your journey on DB',
  planFareComparisonNotes: 'Fare notes',
  planFareComparisonListNote:
    'Listed prices are starting prices. Check what the ticket covers on DB.',
  planFareComparisonBahnCard: 'DB prices exclude your BahnCard.',
  planFareComparisonProfile:
    'DB comparison for 1 adult aged 27–64, second class, one way, no discounts or extras.',
  planFareComparisonRetry: 'Retry fare check',
  planFareComparisonNoPrices: 'No usable DB prices found.',
  planFareComparisonIncomplete: 'Some fares couldn’t be checked.',
  planFareComparisonNoCheaper: 'No cheaper fare among the options checked.',
  planFareComparisonNoOptions: 'No longer or split options found for this ride.',
  planFareComparisonSaving: (amount: string) => `Quoted saving ${amount}`,
  planFareComparisonBaseline: (price: string, listed: boolean) =>
    listed ? `One ticket from ${price}.` : `One ticket ${price}.`,
  planFareComparisonLongerTo: (station: string) => `Longer ticket to ${station}`,
  planFareComparisonLongerFrom: (station: string) => `Longer ticket from ${station}`,
  planFareComparisonLongerHeading: 'Longer bookings',
  planFareComparisonSplitHeading: 'Split tickets',
  planFareComparisonSplitAt: (station: string) => `Split at ${station}`,
  planFareComparisonTransfer: 'Separate tickets may affect missed-connection coverage.',
  planLongerTicketVia: (train: string, via: string) => `Extra train: ${train} at ${via}`,
  planLongerTicketRide: (trains: string) => `Trains to match: ${trains}`,
  planLongerTicketQuotesUnavailable: 'Automatic prices unavailable.',
  planLongerTicketNoMatch: 'No price',
  planLongerTicketChecked: (time: string) => `Checked at ${time} Berlin time`,
  planLongerTicketListPrice: (price: string) => `Listed from ${price}`,
  planLongerTicketOmission: {
    allowed: 'The fare terms allow leaving the extra section unused.',
    prohibited: 'The fare terms require the extra section.',
    unknown: 'Check whether you can skip the extra section.',
  },
  planBuyTicketFlix: 'Buy ticket on FlixBus',
  planTypicalDepartureDelay: 'Typical departure delay',
  planDelayExclusions: 'Delay estimates exclude cancelled trains.',
  planDepartureDelay: (minutes: number, openEnded: boolean): [string, string, string, string] => {
    if (minutes === 0) return ['At least ', '90%', ' of trains leave ', 'on time or early.'];
    const duration = `${minutes} minute${minutes === 1 ? '' : 's'}`;
    return openEnded
      ? ['At least ', '10%', ' of trains leave ', `${duration} late or more.`]
      : ['About ', '10%', ' of trains leave ', `at least ${duration} late.`];
  },
  planReliability: 'Connection reliability',
  planReliabilityOnTime: (threshold: number) => `chance of arriving on time (<${threshold} min)`,
  planAllTransfersCatch: (pct: number) => `Historical chance of making the change: ${pct}%`,
  planAllTransfersRange: (lower: number, upper: number) =>
    `Estimated range for making all changes: ${lower}–${upper}%`,
  planCatchCoverage: (scored: number, total: number) =>
    `Catch estimate available for ${scored} of ${total} changes.`,
  planCatchIt: (pct: number) => `${pct}% historical catch estimate`,
  planCatchRetimed: 'Historical catch estimates use the scheduled change times.',
  planCatchHistoryNote:
    'Catch estimates use past departures at both stops as evidence, including cancellations. Incoming departure delays approximate arrival delays, and the two services are modelled independently.',
  planCatchDependenceNote:
    'Changes can share a train or disruption. The range allows for dependence between the individual catch estimates.',
  planScoredDepartureHistory: 'Departure history for scored services',
  planCatchForecast: (margin: number) =>
    margin < 0
      ? 'Live estimates leave too little time for the walk'
      : margin < 1
        ? 'Live estimates leave less than 1 min spare'
        : `Live estimates leave ${Math.floor(margin)} min spare after the walk`,
  planRowCatch: (pcts: number[]) => `${pcts.map((p) => `${p}%`).join(' and ')} historical catch`,
  planDirect: 'Direct',
  planToChange: (mins: number, station: string) => `${mins} min to change at ${station}`,
  planToChangeEach: (mins: number[]) =>
    `${mins.slice(0, -1).join(', ')} and ${mins[mins.length - 1]} min to change`,
  planChangeGone: 'Onward service leaves before you arrive',
  planChangeShort: (mins: number, walk: number, station: string, others: number) =>
    `${mins} min to change at ${station}, but ${walk} min walk${others ? ` (+${others} more)` : ''}`,
  planMapChangeShort: (mins: number, walk: number) => `${mins} min, ${walk} min walk`,
  planCatchShort: 'A change is shorter than its walk; no catch estimate',
  planIfMissed: 'If missed',
  planMissedLead: (service: string) => `If missed, ${service}`,
  planMissedNone: 'No later connection found.',
  planMissedNext: (line: string, time: string, platform: string | null, later: number) =>
    `${line} at ${time}${platform ? `, ${platform}` : ''} (${later > 0 ? `+${later} min` : 'no later'})`,
  planMissedFrom: (station: string, reach: string, bike: boolean) =>
    `From ${station}${reach ? `, ${reach} ${bike ? 'by bike' : 'on foot'}` : ''}.`,
  planMissedChanges: (n: number) => (n === 1 ? '1 change.' : `${n} changes.`),
  planLegOnTime: (pct: number) => `${pct}% on time`,
  planUsually: (record: string) => `usually ${record}`,
  planReliabilityNotToday: 'From past delay records. Today’s delay is not counted.',
  planReliabilityPartial: (scored: number, total: number) => `${scored} of ${total} legs scored`,
  planReliabilityUnavailable: 'No reliability data',
  planReliabilityAdjustedNote: 'Adjusted by time of day and weekday',
  planReliabilityCorridorNote: (combined: boolean) =>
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
  planSaveStart: 'Save starting point',
  planReplaceStart: 'Replace saved starting point',
  planUseSavedStart: (name: string) => `Saved starting point: ${name}`,
  planRemoveSavedStart: (name: string) => `Remove saved starting point ${name}`,
  planStartSaved: 'Starting point saved in this browser.',
  planStartRemoved: 'Saved starting point removed.',
  planSaveStartFailed: 'Could not update the saved starting point. Check your browser storage.',
  planLocating: 'Finding your location…',
  planRecentTrips: 'Recent trips',
  planRecentPlaces: 'Recent places',
  planRepeat: 'Repeat',
  planClearRecents: 'Clear',
  planClearRecentsLabel: 'Clear recent trips and places',
  planPickMapPrompt: (which: 'from' | 'to') =>
    which === 'from'
      ? 'Tap the map to choose the start point'
      : 'Tap the map to choose the destination',
  planCancel: 'Cancel',
  planMapPoint: 'Map point',
  planMapPointHint: 'Hold or right-click the map anywhere. Drag the pin to adjust.',
  planYesterday: 'Yesterday',
  planSaveJourney: 'Save journey',
  planSavedJourney: 'Saved',
  planSavedCount: (n: number) => `Saved journeys (${n})`,
  planSavedCheckLive: 'Check live',
  planSavedRemove: (label: string) => `Remove saved journey ${label}`,
  planSavedClearAll: 'Clear all',
  planSavedNote: 'Stored in this browser only.',
  planAttribution: 'Journey planning by <a href="https://transitous.org">Transitous</a>',
};

export const t = () => STRINGS;

/** Notes in words, without those that say nothing or the same as another. */
export function noteTexts(notes: readonly string[] = []): string[] {
  return [...new Set(notes.flatMap((note) => t().trainNotes[note] ?? []))];
}

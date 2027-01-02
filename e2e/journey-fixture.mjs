/**
 * One journey, told several ways: Braunschweig to Oldenburg with a bus and two
 * trains, in the shapes Transitous sends. Shared by the planner's browser checks
 * and by before/after screenshots, so both look at the same thing.
 */
export const DAY = '2026-11-18';
export const at = (clock) => `${DAY}T${clock}:00+01:00`;

const stop = (name, stopId, lat, lon) => ({ name, stopId, lat, lon, tz: 'Europe/Berlin' });
const HOME = { name: 'START', lat: 52.268, lon: 10.546, tz: 'Europe/Berlin' };
const GOAL = { name: 'END', lat: 53.139, lon: 8.214, tz: 'Europe/Berlin' };
const JASPER = stop('Jasperallee, Braunschweig', 'jasper', 52.2683, 10.5445);
const SUED = stop('Hauptbahnhof Süd, Braunschweig', 'sued', 52.2512, 10.5405);
const BS = stop('Braunschweig Hbf', 'bs', 52.2525, 10.5385);
const PEINE = stop('Peine', 'peine', 52.3187, 10.2323);
const LEHRTE = stop('Lehrte', 'lehrte', 52.3767, 9.9778);
const HANNOVER = stop('Hannover Hbf', 'hannover', 52.3767, 9.7413);
const NIENBURG = stop('Nienburg(Weser)', 'nienburg', 52.6455, 9.2177);
const VERDEN = stop('Verden(Aller)', 'verden', 52.9211, 9.2362);
const BREMEN = stop('Bremen Hbf', 'bremen', 53.0834, 8.8137);
const DEL = stop('Delmenhorst', 'del', 53.0528, 8.6301);
const OL = stop('Oldenburg(Oldb)Hbf', 'ol', 53.1435, 8.2225);

const seconds = (a, b) => (Date.parse(at(b)) - Date.parse(at(a))) / 1000;

function polyline(points) {
  let lat = 0;
  let lon = 0;
  let out = '';
  for (const point of points) {
    const next = [Math.round(point.lat * 1e5), Math.round(point.lon * 1e5)];
    for (let value of [next[0] - lat, next[1] - lon]) {
      value = value < 0 ? ~(value << 1) : value << 1;
      while (value >= 0x20) {
        out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
        value >>= 5;
      }
      out += String.fromCharCode(value + 63);
    }
    [lat, lon] = next;
  }
  return { points: out, precision: 5 };
}

/** `times` is `[planned, live]`, or one clock time for both. */
const pair = (times) => (Array.isArray(times) ? times : [times, times]);
const departs = (place, times, extra = {}) => {
  const [scheduled, live] = pair(times);
  return { ...place, scheduledDeparture: at(scheduled), departure: at(live), ...extra };
};
const arrives = (place, times, extra = {}) => {
  const [scheduled, live] = pair(times);
  return { ...place, scheduledArrival: at(scheduled), arrival: at(live), ...extra };
};
const calls = (place, times, extra = {}) => ({
  ...arrives(place, times),
  ...departs(place, times),
  ...extra,
});

const walk = (from, to, start, end, distance) => ({
  mode: 'WALK',
  duration: seconds(start, end),
  distance,
  from: departs(from, start),
  to: arrives(to, end),
  legGeometry: polyline([from, to]),
});

/**
 * The usual evening, with anything about it changed. Times are `[planned, live]`.
 */
export function plan({
  bus = {},
  re60 = {},
  re1 = {},
  busTimes = ['18:01', '18:10'],
  walkEnd = '18:15',
  re60Times = ['18:17', '19:02'],
  re1Times = ['19:20', '21:23'],
  re60Track = '5',
  hannoverTracks = ['9', '8'],
} = {}) {
  const live = (times) => pair(times)[1];
  const legs = [
    walk(HOME, JASPER, '17:56', '18:01', 320),
    {
      mode: 'BUS',
      tripId: 'trip-bus',
      routeShortName: '422',
      headsign: 'Klinikum Salzdahlumer Straße',
      agencyName: 'Braunschweiger Verkehrs-GmbH',
      from: departs(JASPER, busTimes[0], { track: 'B' }),
      to: arrives(SUED, busTimes[1], { track: 'B' }),
      intermediateStops: [
        calls(stop('Stadthalle', 'sh', 52.2625, 10.5405), '18:04'),
        calls(stop('Viewegsgarten', 'vg', 52.257, 10.54), '18:07'),
      ],
      ...bus,
    },
    walk(SUED, BS, live(busTimes[1]), walkEnd, 176),
    {
      mode: 'REGIONAL_RAIL',
      tripId: 'trip-re60',
      routeShortName: 'RE60 (95784)',
      headsign: 'Rheine',
      agencyName: 'WestfalenBahn',
      from: departs(BS, re60Times[0], re60Track ? { track: re60Track } : {}),
      to: arrives(HANNOVER, re60Times[1], { track: hannoverTracks[0] }),
      intermediateStops: [calls(PEINE, '18:33'), calls(LEHRTE, '18:49')],
      bikesAllowed: true,
      wheelchairAccessible: 'ACCESSIBLE',
      reservation: 'COMPULSORY',
      ...re60,
    },
    walk(HANNOVER, HANNOVER, live(re60Times[1]), live(re60Times[1]), 0),
    {
      mode: 'REGIONAL_RAIL',
      tripId: 'trip-re1',
      routeShortName: 'RE1 (4430)',
      headsign: 'Norddeich Mole',
      agencyName: 'DB Regio AG Nord',
      from: departs(HANNOVER, re1Times[0], { track: hannoverTracks[1] }),
      to: arrives(OL, re1Times[1], { track: '8' }),
      intermediateStops: [
        calls(NIENBURG, '19:52'),
        calls(VERDEN, '20:14'),
        calls(BREMEN, '20:40'),
        calls(DEL, '20:55'),
      ],
      bikesAllowed: true,
      wheelchairAccessible: 'NOT_ACCESSIBLE',
      reservation: 'NONE',
      ...re1,
    },
    walk(OL, GOAL, live(re1Times[1]), '21:29', 540),
  ];
  // The walk over in Hannover takes the four minutes the router allows.
  const cross = Date.parse(at(live(re60Times[1]))) + 240_000;
  legs[4].duration = 240;
  legs[4].distance = 210;
  legs[4].to = { ...legs[4].to, arrival: new Date(cross).toISOString() };
  for (const leg of legs)
    if (leg.mode !== 'WALK') {
      leg.duration = (Date.parse(leg.to.arrival) - Date.parse(leg.from.departure)) / 1000;
      leg.legGeometry = polyline([leg.from, ...leg.intermediateStops, leg.to]);
    }
  const journey = {
    startTime: at('17:56'),
    endTime: at('21:29'),
    duration: seconds('17:56', '21:29'),
    transfers: 2,
    legs,
  };
  const direct = {
    mode: 'REGIONAL_RAIL',
    tripId: 'trip-later',
    routeShortName: 'RE60 (95786)',
    headsign: 'Rheine',
    agencyName: 'WestfalenBahn',
    duration: seconds('19:17', '22:40'),
    from: departs(BS, '19:17', { track: '5' }),
    to: arrives(OL, '22:40', { track: '3' }),
    legGeometry: polyline([BS, HANNOVER, BREMEN, OL]),
  };
  return {
    itineraries: [
      journey,
      {
        startTime: at('19:17'),
        endTime: at('22:40'),
        duration: direct.duration,
        transfers: 0,
        legs: [direct],
      },
    ],
  };
}

/** What `/trip` says of one of the services in a plan. */
export const tripOf = (body, tripId) => {
  const leg = body.itineraries.flatMap((i) => i.legs).find((l) => l.tripId === tripId);
  return { legs: [leg] };
};

/** The answer to "If you miss it" at Hannover. */
export const onward = {
  itineraries: [
    {
      startTime: at('19:45'),
      endTime: at('21:52'),
      duration: seconds('19:45', '21:52'),
      transfers: 0,
      legs: [
        {
          mode: 'LONG_DISTANCE',
          tripId: 'trip-ic',
          routeShortName: 'IC 2032',
          duration: seconds('19:45', '21:46'),
          from: departs(HANNOVER, '19:45', { track: '11' }),
          to: arrives(OL, '21:46', { track: '8' }),
        },
        walk(OL, GOAL, '21:46', '21:52', 540),
      ],
    },
  ],
};

/** An evening with every service reporting, all delays as given. */
export const LIVE = { bus: { realTime: true }, re60: { realTime: true }, re1: { realTime: true } };
/** Late into Hannover, after the onward train has gone. */
export const BROKEN = {
  ...LIVE,
  busTimes: [
    ['18:01', '18:02'],
    ['18:10', '18:11'],
  ],
  walkEnd: '18:16',
  re60Times: [
    ['18:17', '18:36'],
    ['19:02', '19:22'],
  ],
};
/** The two ends as the page's link carries them. */
export const TRIP =
  'from=~52.26800~10.54600~Kastanienallee+15&to=~53.13900~8.21400~Kaysers+Kamp+20&bike=0';

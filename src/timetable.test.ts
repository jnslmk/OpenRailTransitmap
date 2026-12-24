import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  berlinDate,
  berlinInstant,
  dayStart,
  departuresFrom,
  dropRepeats,
  fetchTimetable,
  isDay,
  isSameService,
  joinRuns,
  mainOrigin,
  pickAnchor,
  splitDirections,
  weekStart,
  type RawEvent,
  type Run,
  type TimetableStation,
} from './timetable.ts';

const T0 = Date.parse('2026-12-16T05:00:00Z');
const min = (n: number) => T0 + n * 60000;
/** `A0 B4 C9`: a run calling at A at minute 0, B at 4 and C at 9. */
function run(id: string, spec: string): Run {
  const calls = spec.split(' ').map((c) => ({ stop: c[0], at: min(Number(c.slice(1))) }));
  return {
    id,
    train: null,
    calls: calls.map(({ stop, at }, i) => ({
      stop,
      arrive: i ? at : null,
      depart: i < calls.length - 1 ? at : null,
    })),
  };
}

test('a service day runs from 3 am to 3 am Berlin time, through both clock changes', () => {
  const hours = (day: string) => (dayStart(addDays(day, 1)) - dayStart(day)) / 3600000;
  assert.equal(new Date(dayStart('2026-12-16')).toISOString(), '2026-12-16T02:00:00.000Z');
  assert.equal(new Date(dayStart('2026-07-01')).toISOString(), '2026-07-01T01:00:00.000Z');
  assert.equal(hours('2026-12-16'), 24);
  // The night before the last Sunday in March loses an hour, October's gains one.
  assert.equal(hours('2027-03-27'), 23);
  assert.equal(hours('2026-10-24'), 25);
});

test('dates are German calendar dates and weeks start on Monday', () => {
  assert.equal(berlinDate(Date.parse('2026-12-15T23:30:00Z')), '2026-12-16');
  assert.equal(weekStart('2026-12-20'), '2026-12-14');
  assert.equal(weekStart('2026-12-14'), '2026-12-14');
  assert.ok(isDay('2028-02-29'));
  for (const bad of [null, '', '2026-02-30', '2026-13-01', '16.12.2026']) assert.ok(!isDay(bad));
});

test('a feed service is matched through train numbers, brands and dropped products', () => {
  const line = (ref: string, mode: 'regional' | 'longdistance' | 'coach') => ({
    id: ref,
    ref,
    mode,
  });
  const is = (l: ReturnType<typeof line>, routeShortName: string, mode: string) =>
    isSameService(l, { routeShortName, mode });
  assert.ok(is(line('RE 50', 'regional'), 'RE50 (83589)', 'REGIONAL_RAIL'));
  assert.ok(is(line('ICE 13', 'longdistance'), '13', 'HIGHSPEED_RAIL'));
  assert.ok(is(line('025', 'coach'), 'FlixBus 025', 'COACH'));
  assert.ok(is(line('FLX 30', 'longdistance'), 'FlixTrain FLX30', 'LONG_DISTANCE'));
  // A bare number is only an ICE line when the train is a long-distance one.
  assert.ok(!is(line('ICE 13', 'longdistance'), '13', 'REGIONAL_RAIL'));
  assert.ok(!is(line('RE 5', 'regional'), 'RE50', 'REGIONAL_RAIL'));
  assert.ok(!is(line('RE 5', 'regional'), '5', 'REGIONAL_RAIL'));
});

const place = (name: string, arrive: number | null, depart: number | null) => ({
  name,
  stopId: name,
  scheduledArrival: arrive === null ? undefined : new Date(min(arrive)).toISOString(),
  scheduledDeparture: depart === null ? undefined : new Date(min(depart)).toISOString(),
});

test('departures and arrivals at the anchor join into whole runs', () => {
  const ends = { tripFrom: place('A', null, null), tripTo: place('C', null, null) };
  const out: RawEvent = {
    ...ends,
    tripId: 'x',
    place: place('B', 10, 12),
    nextStops: [place('C', 20, null)],
  };
  const into: RawEvent = {
    ...ends,
    tripId: 'x',
    place: place('B', 10, 12),
    previousStops: [place('A', null, 0)],
  };
  const [whole] = joinRuns([out], [into], min(0), min(60));
  assert.deepEqual(
    whole.calls.map((c) => c.name),
    ['A', 'B', 'C'],
  );
  // Only its second half was seen, and it did not start here: not a run.
  assert.equal(joinRuns([out], [], min(0), min(60)).length, 0);
  // Starting here, the departure alone is all there is.
  assert.equal(joinRuns([{ ...out, tripFrom: out.place }], [], min(0), min(60)).length, 1);
  // The neighbouring day's run, caught by the slack in the window.
  assert.equal(joinRuns([out], [into], min(13), min(60)).length, 0);
});

test('a train filed twice is kept once, at its full length', () => {
  const long = run('delfi', 'A0 B5 C9 D15');
  const kept = dropRepeats([run('vbn', 'B5 C10 D15'), long, run('next', 'A60 B65 C69 D75')]);
  assert.deepEqual(
    kept.map((r) => r.id),
    ['delfi', 'next'],
  );
});

test('runs sort into two directions whatever their length or branch', () => {
  const directions = splitDirections([
    run('1', 'A0 B5 C9 D15'),
    run('2', 'D20 C26 B30 A35'),
    run('3', 'C40 D46'),
    run('branch', 'A50 B55 X60 Y65'),
    run('branch only', 'Y70 X75'),
  ]);
  assert.deepEqual(
    directions.map((d) => d.runs.map((r) => r.id)),
    [
      ['1', '3', 'branch'],
      ['2', 'branch only'],
    ],
  );
  assert.deepEqual(directions[0].ends, ['D', 'Y']);
  assert.equal(mainOrigin(directions[0]), 'A');
});

test('a direction is read from its start, not from where one early train begins', () => {
  const hourly = [0, 60, 120, 180, 240].map((m) => run(`h${m}`, `A${m} B${m + 5} C${m + 9}`));
  const [d] = splitDirections([...hourly, run('early', 'B-40 C-35')]);
  assert.equal(departuresFrom(d, 'B').length, 6);
  assert.equal(mainOrigin(d), 'A');
});

test('a stop that follows none of the known ones still lands in order', () => {
  const [d] = splitDirections([run('1', 'B5 C9 D15'), run('2', 'A60 C69 D75')]);
  assert.deepEqual(d.stops.indexOf('A') < d.stops.indexOf('C'), true);
  assert.deepEqual(d.stops.slice(-2), ['C', 'D']);
});

test('a ring keeps one direction, and overlapping laps are one departure', () => {
  const [ring, other] = splitDirections([
    run('lap', 'A0 B5 C9 D15 A20'),
    run('lap and on', 'B5 C9 D15 A20 B25 C29'),
    run('later', 'C40 D46 A51 B56'),
  ]);
  assert.equal(other, undefined);
  assert.deepEqual(
    departuresFrom(ring, 'B').map((d) => d.run.id),
    ['lap'],
  );
});

test('coupled trains that part ways stay two departures', () => {
  const [d] = splitDirections([run('1', 'A0 B5 C9'), run('2', 'A0 B5 X9')]);
  assert.equal(departuresFrom(d, 'A').length, 2);
  assert.equal(departuresFrom(d, 'C').length, 0, 'nothing departs from where it ends');
});

const station = (name: string, lon: number, lineCount = 1): TimetableStation => ({
  id: name,
  name,
  at: [lon, 52],
  stopId: `id-${name}`,
  lineCount,
});

test('the line is read from a quiet stop near the middle, then a hub, then the gap', () => {
  const stops = [station('A', 10), station('Hub', 10.5, 30), station('Q', 10.6), station('Z', 11)];
  const first = pickAnchor(stops, [])!;
  assert.equal(first.name, 'Q');
  const rest = stops.filter((s) => s !== first);
  assert.equal(pickAnchor(rest, [first])!.name, 'Hub');
  assert.equal(pickAnchor(rest, [first], true)!.name, 'A');
  assert.equal(pickAnchor([], []), null);
});

/** Answer `/stoptimes` from a set of runs, as the API does for whichever stop is asked about. */
function serve(
  runs: { id: string; ref: string; mode?: string; calls: [string, number, number][] }[],
) {
  const asked: string[] = [];
  const at = (name: string) => ({ lon: 10 + (name.charCodeAt(0) - 65) * 0.1, lat: 52 });
  globalThis.fetch = ((input: string) => {
    const url = new URL(input);
    const stop = url.searchParams.get('stopId')!.replace('id-', '');
    const arriveBy = url.searchParams.get('arriveBy') === 'true';
    const modes = url.searchParams.get('mode')?.split(',') ?? [];
    asked.push(stop);
    if (stop === 'E') return Promise.resolve(new Response('{}', { status: 404 }));
    const stopTimes = runs.flatMap(({ id, ref, mode = 'REGIONAL_RAIL', calls }) => {
      if (!modes.includes(mode)) return [];
      const raw = calls.map(([name, a, d], i) => ({
        ...place(name, i ? a : null, i < calls.length - 1 ? d : null),
        ...at(name),
      }));
      const i = calls.findIndex(([name]) => name === stop);
      if (i < 0 || (arriveBy ? i === 0 : i === calls.length - 1)) return [];
      return [
        {
          tripId: id,
          routeShortName: ref,
          mode,
          place: raw[i],
          tripFrom: raw[0],
          tripTo: raw[raw.length - 1],
          ...(arriveBy ? { previousStops: raw.slice(0, i) } : { nextStops: raw.slice(i + 1) }),
        },
      ];
    });
    return Promise.resolve(new Response(JSON.stringify({ stopTimes })));
  }) as typeof fetch;
  return asked;
}
const line = { id: 'l', ref: 'RE 1', mode: 'regional' as const };
/** For lines whose stops all have whole names: the national list is not needed. */
const nowhere = () => Promise.reject(new Error('asked for every station'));
const letters = (s: string) =>
  [...s].map((name) => station(name, 10 + (name.charCodeAt(0) - 65) * 0.1));

test('a day is fetched from one stop, with the waits and the stops off the map', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  serve([
    {
      id: 'x',
      ref: 'RE1',
      calls: [
        ['A', 0, 0],
        ['B', 5, 9],
        ['C', 15, 15],
        ['D', 20, 20],
      ],
    },
    {
      id: 'other',
      ref: 'RE2',
      calls: [
        ['A', 1, 1],
        ['B', 6, 6],
      ],
    },
  ]);
  const signal = new AbortController().signal;
  const tt = await fetchTimetable(line, letters('ABC'), nowhere, '2026-12-16', signal);
  assert.equal(tt.directions.length, 1);
  const [only] = tt.directions[0].runs;
  assert.deepEqual(
    only.calls.map((c) => tt.stops.get(c.stop)!.name),
    ['A', 'B', 'C', 'D'],
  );
  assert.deepEqual(only.calls[1], { stop: 'B', arrive: min(5), depart: min(9) });
  assert.equal(only.calls[0].arrive, null);
  assert.equal(only.calls[3].depart, null);
});

test('a map light-rail line can be filed under SUBWAY by Transitous', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  serve([
    {
      id: 'line-10',
      ref: '10',
      mode: 'SUBWAY',
      calls: [
        ['A', 0, 0],
        ['B', 5, 6],
        ['C', 10, 10],
      ],
    },
  ]);
  const timetable = await fetchTimetable(
    { id: 'suburban|gvh|10', ref: '10', mode: 'suburban' },
    letters('ABC'),
    nowhere,
    '2026-12-16',
    new AbortController().signal,
  );
  assert.deepEqual(
    timetable.directions.flatMap(({ runs }) => runs.map(({ id }) => id)),
    ['line-10'],
  );
});

test('a refused stop falls back to another, and only a full refusal is an error', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const asked = serve([
    {
      id: 'x',
      ref: 'RE1',
      calls: [
        ['D', 0, 0],
        ['E', 5, 5],
        ['F', 9, 9],
      ],
    },
  ]);
  const signal = new AbortController().signal;
  const tt = await fetchTimetable(line, letters('DEF'), nowhere, '2026-12-16', signal);
  assert.equal(asked[0], 'E');
  assert.equal(tt.directions[0].runs.length, 1);
  globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 503 }));
  await assert.rejects(fetchTimetable(line, letters('DEF'), nowhere, '2026-12-16', signal), /503/);
});

test('every station is asked for only to name a stop nobody else can', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const signal = new AbortController().signal;
  const calls: [string, number, number][] = [
    ['A', 0, 0],
    ['B', 5, 5],
  ];
  serve([{ id: 'x', ref: 'RE1', calls }]);
  const stations = letters('AB');
  stations[1].name = 'Hauptbahnhof';
  let asked = 0;
  const everywhere = () => {
    asked++;
    return Promise.resolve([
      { name: 'Celle Hauptbahnhof', at: [11, 52] as [number, number] },
      { name: 'Peine Hauptbahnhof', at: stations[1].at },
    ]);
  };
  // The feed calls it `B`, which is a whole name as far as anyone can tell.
  await fetchTimetable(line, stations, everywhere, '2026-12-16', signal);
  assert.equal(asked, 0);

  serve([{ id: 'x', ref: 'RE1', calls: [calls[0], ['Bahnhof', 5, 5]] }]);
  stations[1].at = [10 + ('B'.charCodeAt(0) - 65) * 0.1, 52];
  const tt = await fetchTimetable(line, stations, everywhere, '2026-12-16', signal);
  assert.equal(asked, 1);
  assert.deepEqual([...tt.stops.values()].map((s) => s.name).sort(), ['A', 'Peine Hbf']);
});

test('reads a chosen wall-clock time as German time, whatever zone this runs in', () => {
  const read = (day: string, clock: string) => {
    const got = berlinInstant(day, clock);
    if (got.kind === 'skipped') return got.kind;
    return got.kind === 'ok'
      ? got.at.toISOString()
      : [got.first.toISOString(), got.second.toISOString()];
  };
  assert.equal(read('2026-07-01', '08:15'), '2026-07-01T06:15:00.000Z');
  assert.equal(read('2026-12-23', '00:05'), '2026-12-22T23:05:00.000Z');
  // The clocks go forward at 02:00 and back at 03:00.
  assert.equal(read('2027-03-28', '01:59'), '2027-03-28T00:59:00.000Z');
  assert.equal(read('2027-03-28', '02:30'), 'skipped');
  assert.equal(read('2027-03-28', '03:00'), '2027-03-28T01:00:00.000Z');
  assert.deepEqual(read('2026-10-25', '02:30'), [
    '2026-10-25T00:30:00.000Z',
    '2026-10-25T01:30:00.000Z',
  ]);
  assert.equal(read('2026-10-25', '03:00'), '2026-10-25T02:00:00.000Z');
});

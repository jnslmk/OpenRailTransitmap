import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';

import { applyLive, liveBoard } from './db-live.ts';
import { setNearbyStations } from './iris.ts';
import type { Departure } from './live.ts';
import type { Itinerary, Leg, LegPlace } from './routing.ts';
import { noteTexts } from './strings.ts';

/** The day before Christmas Eve, 18:00 in Germany. */
const NOW = new Date('2026-12-23T17:00:00Z');
const at = (clock: string, day = 23) => {
  const [h, m] = clock.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, day, h - 1, m));
};
const clock = (date: Date | null) =>
  date?.toLocaleTimeString('en-GB', {
    timeZone: 'Europe/Berlin',
    hour: '2-digit',
    minute: '2-digit',
  });

// Three stations by longitude. Answers are cached by station for the life of
// the module, so every test has numbers of its own.
let base = 8000000;
const evas = () => ({ a: String(base + 1), b: String(base + 2), c: String(base + 3) });
let fetched: string[] = [];
const DB_NAMES = ['', 'Astadt Hbf', 'Bdorf', 'Cheim'];

/** Serves plans and changes keyed by station letter; anything else is a 404. */
function serve(
  context: TestContext,
  feed: Record<string, { plan: string; changes?: string; name?: string }>,
) {
  const byEva = new Map(Object.entries(evas()).map(([letter, eva]) => [eva, feed[letter]]));
  context.mock.timers.enable({ apis: ['Date'], now: NOW });
  context.mock.method(globalThis, 'fetch', (url: string) => {
    fetched.push(url);
    const [, kind, eva, day, hour] = /timetable\/(\w+)\/([^/]+)(?:\/(\d+)\/(\d+))?/.exec(url) ?? [];
    // The one station the map has no number for.
    if (kind === 'station' && eva === 'Zweistadt')
      return Promise.resolve(
        new Response(`<stations><station name="Zweistadt" eva="${evas().a}"/></stations>`),
      );
    if (kind === 'station')
      return Promise.resolve(
        new Response(
          `<stations><station name="${byEva.get(eva)?.name ?? DB_NAMES[Number(eva) % 10]}" eva="${eva}"/></stations>`,
        ),
      );
    const station = byEva.get(eva);
    if (!station) return Promise.resolve(new Response('', { status: 404 }));
    if (kind === 'fchg')
      return Promise.resolve(
        station.changes === undefined
          ? new Response('', { status: 503 })
          : new Response(`<timetable>${station.changes}</timetable>`),
      );
    if (day > '261224') return Promise.resolve(new Response('', { status: 404 }));
    // Only the trains of the hour asked for, as DB does it.
    const trains = station.plan
      .split(/(?=<s )/)
      .filter((s) => new RegExp(`pt="${day}${hour}`).test(s));
    return Promise.resolve(new Response(`<timetable>${trains.join('')}</timetable>`));
  });
}

beforeEach(() => {
  base += 10;
  fetched = [];
  const { a, b, c } = evas();
  setNearbyStations((lon) =>
    Promise.resolve(
      [a, b, c]
        .filter((_, i) => i + 11 === lon)
        .map((eva) => ({ eva, name: DB_NAMES[Number(eva) % 10] })),
    ),
  );
});
afterEach(() => setNearbyStations(() => Promise.resolve([])));

const place = (
  name: string,
  lon: number,
  time: string,
  more: Partial<LegPlace> = {},
): LegPlace => ({
  name,
  lon: lon + 10,
  lat: 52,
  stopId: `de-DELFI_${name}`,
  scheduled: at(time),
  actual: at(time),
  track: null,
  scheduledTrack: null,
  tz: 'Europe/Berlin',
  ...more,
});

const leg = (from: LegPlace, to: LegPlace, more: Partial<Leg> = {}): Leg => ({
  mode: 'REGIONAL_RAIL',
  transit: true,
  line: 'RE1',
  trainNumber: '101',
  headsign: to.name,
  operator: '',
  colour: null,
  from,
  to,
  seconds: (+to.actual! - +from.actual!) / 1000,
  metres: null,
  realTime: false,
  cancelled: false,
  bikesAllowed: null,
  wheelchairAccessible: null,
  reservation: null,
  intermediateStops: [],
  url: '',
  path: [],
  ...more,
});

const walk = (from: LegPlace, to: LegPlace) =>
  leg(from, to, { mode: 'WALK', transit: false, line: '', trainNumber: null });

const journey = (...legs: Leg[]): Itinerary => {
  const [start, end] = [legs[0].from.actual!, legs[legs.length - 1].to.actual!];
  return {
    id: 'x',
    start,
    end,
    seconds: (+end - +start) / 1000,
    transfers: 0,
    legs,
    bikeSeconds: 0,
    direct: false,
    fare: null,
  };
};

/** RE1 101 from Astadt 18:10 to Bdorf 18:40, then RE2 202 at 18:50 to Cheim 19:20. */
const TRAINS = {
  a: `<s id="r1-2612231810-1"><tl c="RE" n="101"/><dp pt="2612231810" pp="5" l="RE1" ppth="Bdorf"/></s>`,
  b: `<s id="r1-2612231810-2"><tl c="RE" n="101"/><ar pt="2612231840" pp="1" l="RE1" ppth="Astadt Hbf"/></s>
      <s id="r2-2612231850-1"><tl c="RE" n="202"/><dp pt="2612231850" pp="2" l="RE2" ppth="Cheim"/></s>`,
  c: `<s id="r2-2612231850-2"><tl c="RE" n="202"/><ar pt="2612231920" pp="3" l="RE2" ppth="Bdorf"/></s>`,
};
const change = (id: string, body: string) => `<s id="${id}" eva="1">${body}</s>`;

const twoTrains = () => {
  const first = leg(
    place('Astadt Hbf', 1, '18:10', { track: '9', scheduledTrack: '9' }),
    place('Bdorf', 2, '18:40'),
  );
  const second = leg(place('Bdorf', 2, '18:50'), place('Cheim', 3, '19:20'), {
    line: 'RE2',
    trainNumber: '202',
  });
  return journey(
    walk(place('START', 0, '18:05'), place('Astadt Hbf', 1, '18:10')),
    first,
    walk(place('Bdorf', 2, '18:40'), place('Bdorf', 2, '18:43')),
    second,
    walk(place('Cheim', 3, '19:20'), place('END', 0, '19:30')),
  );
};

describe('journeys', () => {
  it('overrules a wrong platform and shows a move', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp cp="7"/>') },
      b: { plan: TRAINS.b, changes: '' },
      c: { plan: TRAINS.c, changes: '' },
    });
    const it = twoTrains();
    assert.equal(await applyLive([it]), true);
    assert.equal(it.legs[1].from.track, '7');
    assert.equal(it.legs[1].from.scheduledTrack, '5');
    assert.equal(it.legs[1].to.track, '1');
    // A platform is no word on the time.
    assert.equal(it.legs[1].realTime, false);
    assert.equal(it.seconds, 85 * 60);
  });

  it('moves walks, ends and durations with the trains', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231820"/>') },
      b: {
        plan: TRAINS.b,
        changes:
          change('r1-2612231810-2', '<ar ct="2612231855"/>') +
          change('r2-2612231850-1', '<dp ct="2612231852"/>'),
      },
      c: { plan: TRAINS.c, changes: change('r2-2612231850-2', '<ar ct="2612231925"/>') },
    });
    const it = twoTrains();
    await applyLive([it]);
    assert.deepEqual(
      it.legs.map((l) => [clock(l.from.actual), clock(l.to.actual)]),
      [
        ['18:15', '18:20'],
        ['18:20', '18:55'],
        ['18:55', '18:58'],
        ['18:52', '19:25'],
        ['19:25', '19:35'],
      ],
    );
    assert.deepEqual([clock(it.start), clock(it.end)], ['18:15', '19:35']);
    assert.equal(it.seconds, (+it.end - +it.start) / 1000);
    assert.equal(it.legs[1].seconds, 35 * 60);
    assert.equal(it.legs[1].realTime, true);
    // The plan is what identifies a journey and must not move.
    assert.equal(clock(it.legs[1].from.scheduled), '18:10');
  });

  it('carries a delay on when only the departure is known', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231825"/>') },
      b: { plan: '', changes: '' },
    });
    const it = twoTrains();
    await applyLive([it]);
    assert.equal(clock(it.legs[1].to.actual), '18:55');
    assert.equal(it.legs[1].seconds, 30 * 60);
  });

  it('carries a delay on when the arrival is older news', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231850"/>') },
      b: { plan: TRAINS.b, changes: change('r1-2612231810-2', '<ar ct="2612231840"/>') },
    });
    const it = twoTrains();
    await applyLive([it]);
    assert.equal(clock(it.legs[1].from.actual), '18:50');
    assert.equal(clock(it.legs[1].to.actual), '19:20');
  });

  it('moves the stops on the way along', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231825"/>') },
      b: { plan: '', changes: '' },
    });
    const it = twoTrains();
    it.legs[1].intermediateStops = [place('Zwischen', 1.5, '18:25')];
    await applyLive([it]);
    assert.equal(clock(it.legs[1].intermediateStops[0].actual), '18:40');
    assert.equal(clock(it.legs[1].intermediateStops[0].scheduled), '18:25');
  });

  it('does not make a train early because it leaves on time after all', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231810"/>') },
      b: { plan: '', changes: '' },
    });
    const it = twoTrains();
    // Transitous has it leave 6 minutes late and catch up on the way.
    it.legs[1].from.actual = at('18:16');
    await applyLive([it]);
    assert.equal(clock(it.legs[1].from.actual), '18:10');
    assert.equal(clock(it.legs[1].to.actual), '18:40');
  });

  it('cancels a train that does not call at either end, with the reason', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: '' },
      b: {
        plan: TRAINS.b,
        changes: change(
          'r1-2612231810-2',
          '<ar cs="c" cpth=""><m id="1" t="d" c="36" ts="1"/></ar>',
        ),
      },
    });
    const it = twoTrains();
    await applyLive([it]);
    assert.equal(it.legs[1].cancelled, true);
    assert.deepEqual(noteTexts(it.legs[1].notes), ['Technical fault on the train']);
    assert.equal(clock(it.legs[1].to.actual), '18:40');
  });

  it('believes DB that a train runs only if it says so at both ends', async (context) => {
    const running = change('r1-2612231810-1', '<dp ct="2612231810"/>');
    serve(context, {
      a: { plan: TRAINS.a, changes: running },
      b: { plan: TRAINS.b, changes: change('r1-2612231810-2', '<ar ct="2612231840"/>') },
    });
    const it = twoTrains();
    it.legs[1].cancelled = true;
    it.legs[3].cancelled = true;
    await applyLive([it]);
    assert.equal(it.legs[1].cancelled, false);
    assert.equal(it.legs[3].cancelled, true);
  });

  it('gives a reason only for a train that is late, and only one it knows', async (context) => {
    const d = (code: string) => `<m id="${code}" t="d" c="${code}" ts="1"/>`;
    const h = (cat: string, to: string) =>
      `<m id="${cat}" t="h" cat="${cat}" from="2612231000" to="${to}" ts="1"/>`;
    serve(context, {
      a: {
        plan: TRAINS.a,
        changes: change(
          'r1-2612231810-1',
          `${h('BAUARBEITEN', '2612232300')}${h('POLIZEIEINSATZ', '2612231200')}<dp ct="2612231810">${d('43')}</dp>`,
        ),
      },
      b: {
        plan: TRAINS.b,
        changes: change('r2-2612231850-1', `<dp ct="2612231859">${d('900')}</dp>`),
      },
    });
    const it = twoTrains();
    await applyLive([it]);
    assert.deepEqual(noteTexts(it.legs[1].notes), ['Engineering works']);
    assert.deepEqual(noteTexts(it.legs[3].notes), []);
  });

  it('leaves a train it cannot match alone', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231820" cp="7"/>') },
      b: { plan: TRAINS.b, changes: '' },
    });
    const it = twoTrains();
    it.legs[1].trainNumber = '103';
    it.legs[3].trainNumber = '203';
    const before = structuredClone(it);
    assert.equal(await applyLive([it]), false);
    assert.deepEqual(it, before);
  });

  it('leaves everything alone when DB fails', async (context) => {
    serve(context, { a: { plan: TRAINS.a } });
    const it = twoTrains();
    const before = structuredClone(it);
    assert.equal(await applyLive([it]), false);
    assert.deepEqual(it, before);
  });

  it('does not ask about trams, buses or trains abroad', async (context) => {
    serve(context, {});
    const it = twoTrains();
    it.legs[1].mode = 'TRAM';
    it.legs[3].from.lon = it.legs[3].to.lon = 16.4;
    assert.equal(await applyLive([it]), false);
    assert.equal(await liveBoard([tram], station, NOW), null);
    assert.deepEqual(fetched, []);
  });

  it('knows a German station by where it is, not by whose feed it is in', async (context) => {
    serve(context, { a: { plan: TRAINS.a, changes: '' } });
    const it = twoTrains();
    it.legs[1].from.stopId = 'at-Railway-Current-Reference-Data-2026_de:11000:900003200:1:51';
    assert.equal(await applyLive([it]), true);
  });

  it('distrusts two ends of different runs without a number', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: '' },
      b: { plan: TRAINS.b.replace('r1-2612231810-2', 'r9-2612231810-2'), changes: '' },
    });
    const it = twoTrains();
    it.legs[1].trainNumber = null;
    await applyLive([it]);
    assert.equal(it.legs[1].from.track, '9');
  });

  it('follows a delay over midnight', async (context) => {
    serve(context, {
      a: {
        plan: `<s id="n-2612232355-1"><tl c="RE" n="101"/><dp pt="2612232355" pp="5" l="RE1" ppth="Bdorf"/></s>`,
        changes: change('n-2612232355-1', '<dp ct="2612240010"/>'),
      },
      b: {
        plan: `<s id="n-2612232355-2"><tl c="RE" n="101"/><ar pt="2612240025" pp="1" l="RE1" ppth="Astadt Hbf"/></s>`,
        changes: change('n-2612232355-2', '<ar ct="2612240041"/>'),
      },
    });
    const [from, to] = [place('Astadt Hbf', 1, '23:55'), place('Bdorf', 2, '00:25')];
    to.scheduled = to.actual = at('00:25', 24);
    const it = journey(leg(from, to));
    await applyLive([it]);
    assert.equal(+it.start, +at('00:10', 24));
    assert.equal(+it.end, +at('00:41', 24));
  });
});

describe('a train another one takes over from', () => {
  const standIn = (stop: string) =>
    `<s id="q1-2612231810-2"><tl c="RE" n="9101"/><ref><tl c="RE" n="101"/></ref>${stop}</s>`;
  const legs = () => leg(place('Astadt Hbf', 1, '18:10'), place('Bdorf', 2, '18:40'));

  it('follows it if it can be boarded', async (context) => {
    serve(context, {
      a: {
        plan: TRAINS.a,
        changes:
          change('r1-2612231810-1', '<dp cs="c"/>') +
          standIn('<dp pt="2612231810" ct="2612231812" l="RE1" ppth="Bdorf"/>'),
      },
      b: {
        plan: TRAINS.b,
        changes:
          change('r1-2612231810-2', '<ar cs="c"/>') +
          standIn('<ar pt="2612231840" ct="2612231843" l="RE1" ppth="Astadt Hbf"/>'),
      },
    });
    const trip = journey(legs());
    await applyLive([trip]);
    assert.equal(trip.legs[0].cancelled, false);
    assert.deepEqual(
      [trip.legs[0].from, trip.legs[0].to].map((p) => clock(p.actual)),
      ['18:12', '18:43'],
    );
  });

  it('says nothing of the arrival if it only joins on the way', async (context) => {
    serve(context, {
      a: { plan: TRAINS.a, changes: change('r1-2612231810-1', '<dp ct="2612231810"/>') },
      b: {
        plan: TRAINS.b,
        changes:
          change('r1-2612231810-2', '<ar cs="c"/>') +
          standIn('<ar pt="2612231840" ct="2612231843" cp="7" l="RE1" ppth="Astadt Hbf"/>'),
      },
    });
    const trip = journey(legs());
    await applyLive([trip]);
    assert.deepEqual(trip.legs[0].dbLive, { from: true, to: false });
    assert.equal(trip.legs[0].to.track, null);
  });
});

const BOARD_PLAN = `
<s id="d1-1"><tl c="RE" n="101"/><dp pt="2612231810" pp="5" l="RE1" ppth="Bdorf"/></s>
<s id="d2-1"><tl c="ICE" n="586"/><dp pt="2612231812" pp="8" ppth="Hamburg Hbf"/></s>
<s id="d3-1"><tl c="ICE" n="941"/><dp pt="2612231815" pp="9" ppth="Berlin Hbf"/></s>
<s id="d4-1"><tl c="RB" n="77"/><dp pt="2612231745" pp="3" l="RB7" ppth="Cheim"/></s>
<s id="d5-1"><tl c="Bus" n="78"/><dp pt="2612231811" l="RB7" ppth="Cheim"/></s>
<s id="d6-1"><tl c="RE" n="79"/><dp pt="2612231811" pp="1" hi="1" l="RE9" ppth="Bdorf"/></s>
<s id="d7-1"><tl c="RE" n="80"/><dp pt="2612231845" pp="1" l="RE9" ppth="Bdorf"/></s>
<s id="d8-1"><tl c="S" n="81"/><dp pt="2612231813" pp="1" l="S1" ppth="Bdorf"/></s>`;

const departure = (more: Partial<Departure> & { time: string }): Departure => {
  const { time, ...rest } = more;
  return {
    line: 'RE1 (101)',
    trainNumber: '101',
    colour: null,
    headsign: 'Bdorf',
    cancelled: false,
    realTime: false,
    scheduled: at(time),
    actual: at(time),
    delayMinutes: 0,
    track: null,
    tz: 'Europe/Berlin',
    lineModes: ['regional', 'suburban'],
    ...rest,
  };
};
const tram = departure({ time: '18:20', line: '7', trainNumber: '5', lineModes: ['tram'] });
const station = { name: 'Astadt Hauptbahnhof', lon: 11, lat: 52 };
const lines = (board: Departure[] | null) => board?.map((d) => d.line);

describe('a departure board', () => {
  it('keeps the cancelled 20:20 Hannover RE 4432 visible when the feed still predicts it or drops it', async (context) => {
    const id = '-7095795228517801950-2612232020-1';
    const now = at('20:26');
    const hannover = { name: 'Hannover Hauptbahnhof', lon: 11, lat: 52 };
    const predicted = departure({
      time: '20:20',
      line: 'RE8 (4432)',
      trainNumber: '4432',
      headsign: 'Bremen Hbf',
      realTime: true,
    });
    serve(context, {
      a: {
        name: 'Hannover Hbf',
        plan: `<s id="${id}"><tl f="N" t="p" o="800295" c="RE" n="4432"/>
          <dp pt="2612232020" pp="12" l="RE8" ppth="Wunstorf|Bremen Hbf"/></s>`,
        changes: change(id, '<dp ct="2612232020" cs="c" clt="2612232019" l="RE8"/>'),
      },
    });
    setNearbyStations(() => Promise.resolve([{ eva: evas().a, name: 'Hannover Hbf' }]));

    const cityService = { ...tram, scheduled: at('20:30'), actual: at('20:30') };
    const otherTrain = { ...predicted, line: 'RE8 (4436)', trainNumber: '4436' };
    for (const departures of [[predicted], [], [cityService], [otherTrain]]) {
      const board = await liveBoard(departures, hannover, now, true);
      assert.equal(board?.[0]?.trainNumber, '4432');
      assert.equal(board?.[0]?.cancelled, true);
      assert.equal(clock(board?.[0]?.scheduled ?? null), '20:20');
    }

    const first = leg(
      { ...place(hannover.name, 1, '20:20'), track: '12' },
      place('Bremen Hbf', 2, '21:39'),
      { line: 'RE8', trainNumber: '4432', realTime: true },
    );
    const connection = leg(place('Bremen Hbf', 2, '21:54'), place('Oldenburg Hbf', 3, '22:23'));
    await applyLive([journey(first, connection)]);
    assert.equal(first.cancelled, true);
    assert.equal(connection.cancelled, false);
  });

  it('overrules the rows it knows and adds the trains left out', async (context) => {
    serve(context, {
      a: {
        plan: BOARD_PLAN,
        changes:
          change('d1-1', '<dp ct="2612231816" cp="7"><m id="1" t="d" c="43" ts="1"/></dp>') +
          change('d3-1', '<dp cs="c" cpth=""/>') +
          change('d4-1', '<dp ct="2612231817"/>'),
      },
    });
    const rows = [
      departure({ time: '18:10', track: '5' }),
      departure({ time: '18:13', line: 'S1', trainNumber: '999' }),
      tram,
    ];
    const before = structuredClone(rows);
    const board = await liveBoard(rows, station, NOW);
    assert.deepEqual(lines(board), ['ICE 586', 'S1', 'ICE 941', 'RE1 (101)', 'RB7', '7']);

    const re1 = board![3];
    assert.equal(clock(re1.actual), '18:16');
    assert.equal(re1.delayMinutes, 6);
    assert.equal(re1.realTime, true);
    assert.equal(re1.track, '7');
    assert.equal(re1.trackWas, '5');
    assert.deepEqual(noteTexts(re1.notes), ['Delayed train ahead']);

    assert.equal(board![2].cancelled, true);
    assert.equal(board![2].headsign, 'Berlin Hbf');
    assert.equal(board![2].realTime, true);
    // Due in the hour before, and still to come.
    assert.equal(board![4].delayMinutes, 32);
    assert.deepEqual(board![5], tram);
    assert.deepEqual(rows, before);
  });

  it('shows a train two feeds filed only once', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const rows = [departure({ time: '18:10' }), departure({ time: '18:10', headsign: 'Bdorf Bf' })];
    assert.deepEqual(lines(await liveBoard(rows, station, NOW)), ['RE1 (101)']);
  });

  it('keeps a recently elapsed DB prediction until a departure is observed', async (context) => {
    serve(context, {
      a: { plan: BOARD_PLAN, changes: change('d4-1', '<dp ct="2612231755"/>') },
    });
    const late = departure({ time: '17:45', line: 'RB7', trainNumber: '77', actual: at('18:05') });
    const pending = await liveBoard([late, tram], station, NOW);
    assert.equal(clock(pending?.find((d) => d.line === 'RB7')?.actual ?? null), '17:55');
    const observed = { ...late, actual: at('17:57'), departureObserved: true };
    assert.equal(lines(await liveBoard([observed, tram], station, NOW))?.includes('RB7'), false);
  });

  it('looks for a train by a name two towns share, but lists none of its others', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const shared = (is: boolean) =>
      setNearbyStations(
        () => Promise.resolve([]),
        () => Promise.resolve(is),
      );
    const byName = { ...station, name: 'Zweistadt' };
    const rows = [departure({ time: '18:10' }), tram];
    shared(true);
    const board = await liveBoard(rows, byName, NOW);
    assert.deepEqual(lines(board), ['RE1 (101)', '7']);
    assert.equal(board![0].track, '5');
    shared(false);
    assert.ok((await liveBoard(rows, byName, NOW))!.length > 2);
  });

  it('goes by DB where the sources disagree on the planned minute', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: change('d1-1', '<dp cs="c" cpth=""/>') } });
    const board = await liveBoard([departure({ time: '18:13' })], station, NOW);
    assert.deepEqual(
      board?.filter((d) => d.trainNumber === '101').map((d) => [d.cancelled, clock(d.scheduled)]),
      [[true, '18:10']],
    );
  });

  it('counts no delay between two plans', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const [re1] = (await liveBoard([departure({ time: '18:13' })], station, NOW))!;
    assert.deepEqual([re1.line, re1.delayMinutes, clock(re1.actual)], ['RE1 (101)', 0, '18:10']);
  });

  it('does not list a train twice that is too far off to be matched', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: change('d1-1', '<dp cs="c" cpth=""/>') } });
    const board = await liveBoard([departure({ time: '18:18' })], station, NOW);
    assert.deepEqual(
      board?.filter((d) => d.trainNumber === '101').map((d) => d.cancelled),
      [false],
    );
  });

  it('lists the train that runs in place of a cancelled one, once', async (context) => {
    const standIn =
      '<s id="r1-1"><tl c="RE" n="9101"/><ref><tl c="RE" n="101"/></ref>' +
      '<dp pt="2612231810" ct="2612231812" cp="6" l="RE1" ppth="Bdorf"/></s>';
    const changes = change('d1-1', '<dp cs="c" cpth=""/>') + standIn;
    serve(context, { a: { plan: BOARD_PLAN, changes } });
    const re1 = (board: Departure[] | null) =>
      board
        ?.filter((d) => d.line.startsWith('RE1'))
        .map((d) => [d.cancelled, clock(d.actual), d.track]);
    const row = departure({ time: '18:10', cancelled: true });
    assert.deepEqual(re1(await liveBoard([row, tram], station, NOW)), [[false, '18:12', '6']]);
    assert.deepEqual(re1(await liveBoard([], station, NOW)), [[false, '18:12', '6']]);
  });

  it('finds what is left out in the last hour on show', async (context) => {
    const plan = `${BOARD_PLAN}<s id="d9-1"><tl c="RE" n="90"/><dp pt="2612231903" pp="1" l="RE3" ppth="Bdorf"/></s>`;
    serve(context, { a: { plan, changes: '' } });
    const last = departure({ time: '19:08', line: '7', trainNumber: '5', lineModes: ['tram'] });
    const rows = [departure({ time: '18:55', line: 'RE4', trainNumber: '4' }), last];
    const board = await liveBoard(rows, station, at('18:52'));
    assert.deepEqual(lines(board), ['RE4', 'RE3', '7']);
  });

  it('takes no other trains from a neighbouring station', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const near = { ...station, name: 'Astadt Süd' };
    const rows = [departure({ time: '18:10' }), tram];
    assert.deepEqual(lines(await liveBoard(rows, near, NOW)), ['RE1 (101)', '7']);
  });

  it('does not take a number of another register for a DB station', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const eva = evas().a;
    setNearbyStations(() => Promise.resolve([{ eva, name: 'Frankfurt (Main) Hauptbahnhof' }]));
    const frankfurt = { ...station, name: 'Frankfurt (Main) Hauptbahnhof' };
    assert.equal(await liveBoard([departure({ time: '18:10' }), tram], frankfurt, NOW), null);
  });

  it('lists DB trains when Transitous has none', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    assert.deepEqual(lines(await liveBoard([], station, NOW)), [
      'RE1',
      'ICE 586',
      'S1',
      'ICE 941',
      'RE9',
    ]);
  });

  it('has nothing to say when DB fails', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN } });
    assert.equal(await liveBoard([departure({ time: '18:10' }), tram], station, NOW), null);
  });

  it('gives the usual platform beyond the published timetable', async (context) => {
    serve(context, { a: { plan: BOARD_PLAN, changes: '' } });
    const row = departure({ time: '18:10' });
    row.scheduled = row.actual = at('18:10', 30);
    const board = await liveBoard([row], station, NOW);
    const far = board?.find((d) => d.trainNumber === '101' && +d.scheduled! === +row.scheduled!);
    assert.equal(far?.track, '5');
    assert.equal(far?.trackUsual, true);
  });
});

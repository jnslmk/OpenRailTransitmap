import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';

import shipped from '../data/likely-late.json' with { type: 'json' };
import {
  currentEstimate,
  estimateDelays,
  estimateLater,
  germanHour,
  incomingTrain,
  lastStop,
  lateCategory,
  lateInput,
  learnedUntil,
} from './delay-estimate.ts';
import { joinTrains, readTrains, setNearbyStations } from './iris.ts';
import { predictLate, type LateInput, type LateModel } from './likely-late.ts';
import type { Itinerary, Leg } from './routing.ts';

const model = shipped as unknown as LateModel;
/** A Wednesday, 18:00 in Germany. */
const NOW = new Date('2026-12-23T17:00:00Z');
const at = (clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, 23, h - 1, m));
};
const db = (clock: string) => `261223${clock.replace(':', '')}`;

/** A train at a station, as DB's plan has it. `run` names it at every station. */
interface Stop {
  run: string;
  from: string;
  stop?: number;
  line?: string;
  owner?: string;
  category?: string;
  flag?: string;
  ar?: { at: string; path: string; platform?: string };
  dp?: { at: string; path: string; platform?: string };
}
const idOf = ({ run, from, stop = 1 }: Stop) => `-${run}-${db(from)}-${stop}`;
function planned(stop: Stop): string {
  const { line = 'RB1', owner = 'R9', category = 'RB', flag = 'N', ar, dp } = stop;
  const event = (tag: 'ar' | 'dp', e: Stop['ar']) =>
    e ? `<${tag} pt="${db(e.at)}" pp="${e.platform ?? '1'}" l="${line}" ppth="${e.path}"/>` : '';
  return `<s id="${idOf(stop)}"><tl c="${category}" n="${stop.run}" o="${owner}" f="${flag}"/>${event('ar', ar)}${event('dp', dp)}</s>`;
}
/** DB's forecast, which is also how it says that a train has been there. */
const now = (stop: Stop, times: { ar?: string; dp?: string }) =>
  `<s id="${idOf(stop)}">${(['ar', 'dp'] as const)
    .map((tag) => (times[tag] ? `<${tag} ct="${db(times[tag])}"/>` : ''))
    .join('')}</s>`;
const changesOf = (xml: string) =>
  new Map(readTrains(xml).map((train) => [train.id, train] as const));
const trains = (stops: Stop[], changes = '') =>
  joinTrains(readTrains(stops.map(planned).join('')), changesOf(changes));

/** The rider's train: from Astadt 17:20 by Bmitte 17:51 to Cdorf 18:20 and on to Dstadt. */
const TRAIN = { run: '1', from: '17:20' };
const AT_B: Stop = {
  ...TRAIN,
  stop: 2,
  ar: { at: '17:50', path: 'Astadt' },
  dp: { at: '17:51', path: 'Cdorf|Dstadt' },
};
const AT_C: Stop = {
  ...TRAIN,
  stop: 3,
  ar: { at: '18:20', path: 'Astadt|Bmitte' },
  dp: { at: '18:21', path: 'Dstadt' },
};
const AT_D: Stop = { ...TRAIN, stop: 4, ar: { at: '18:45', path: 'Astadt|Bmitte|Cdorf' } };

const input = (stop: Stop, others: Stop[] = [], changes = '', whereabouts = {}) => {
  const all = trains([stop, ...others], changes);
  return lateInput({ eva: '8000003', train: all[0] }, all, whereabouts, NOW);
};

describe('the inputs of the model', () => {
  it('describes a train as the training did', () => {
    assert.deepEqual(
      input(AT_C, [], now(AT_C, { ar: '18:22', dp: '18:24' }), {
        seen: { planned: at('17:51'), delay: 8 },
      }),
      {
        category: 'regional',
        line: 'R9|RB1',
        eva: 8000003,
        // By its departure, as long as it has one.
        lead: 21,
        hour: 18,
        day: 'weekday',
        shown: 3,
        seen: { delay: 8, run: 30 },
        ends: false,
        ride: 61,
        here: [],
        around: [],
      },
    );
    assert.equal(input(AT_D)!.ends, true);
    assert.equal(input(AT_D)!.lead, 45);
  });

  it('does not take silence, or a forecast half cancelled, for punctuality', () => {
    assert.equal(input(AT_C)!.shown, null);
    const half = `<s id="${idOf(AT_C)}"><ar cs="c"/><dp ct="${db('18:24')}"/></s>`;
    assert.equal(input(AT_C, [], half)!.shown, null);
  });

  it('takes the trains gone the same way, and all that have just gone', () => {
    const other = (run: string, left: string, more: Partial<Stop> = {}): Stop => ({
      run,
      from: '16:00',
      dp: { at: left, path: 'Dstadt' },
      ...more,
    });
    const others = [
      other('2', '17:50'),
      other('3', '16:45'),
      other('4', '16:20'),
      other('5', '17:40', { dp: { at: '17:40', path: 'Bmitte|Astadt' } }),
      other('6', '17:41', { line: 'RB2' }),
      other('7', '17:42', { owner: 'X2' }),
      other('8', '17:55'),
      other('9', '17:30', { category: 'Bus' }),
    ];
    const gone: Record<string, string> = {
      2: '17:52',
      3: '16:50',
      4: '16:40',
      5: '17:43',
      6: '17:45',
      7: '17:47',
      // Late, and still here.
      8: '18:05',
      9: '17:59',
    };
    const changes = others.map((o) => now(o, { dp: gone[o.run] })).join('');
    const { here, around } = input(AT_C, others, changes)!;
    // Its own line and way within 90 minutes; whatever ran within 45, but no buses.
    assert.deepEqual(here, [2, 5]);
    assert.deepEqual(around, [2, 3, 4, 5]);
  });

  it('knows which trains the model covers', () => {
    const kind = (category: string, flag = 'N') =>
      lateCategory(trains([{ ...AT_C, category, flag }])[0]);
    assert.equal(kind('S', 'S'), 'sbahn');
    assert.equal(kind('RE'), 'regional');
    assert.equal(kind('ME', 'D'), 'regional');
    assert.equal(kind('ICE', 'F'), null);
    assert.equal(kind('FLX', 'D'), null);
    assert.equal(input({ ...AT_C, category: 'IC', flag: 'F' }), null);
  });

  it('has none for a train DB has added to its plan', () => {
    const [added] = joinTrains([], changesOf(planned(AT_C)));
    assert.equal(added.planned, false);
    assert.equal(lateInput({ eva: '8000003', train: added }, [], {}, NOW), null);
  });

  it('tells the hour and the day by German clocks', () => {
    assert.deepEqual(germanHour(new Date('2026-12-26T23:30:00Z')), { hour: 0, day: 'sunday' });
    assert.deepEqual(germanHour(new Date('2026-07-10T22:10:00Z')), { hour: 0, day: 'saturday' });
    assert.deepEqual(germanHour(NOW), { hour: 18, day: 'weekday' });
  });
});

describe('the train it is formed from', () => {
  const START: Stop = { run: '1', from: '18:30', dp: { at: '18:30', path: 'Bmitte' } };
  const ends = (run: string, arrives: string, more: Partial<Stop> = {}): Stop => ({
    run,
    from: '16:00',
    stop: 9,
    ar: { at: arrives, path: 'Zett' },
    ...more,
  });
  const incoming = (others: Stop[], changes = '') => {
    const all = trains([START, ...others], changes);
    const { other, ...known } = incomingTrain(all[0], all, NOW) ?? {};
    return other && known;
  };

  it('is the last to end at its platform, of any line', () => {
    const [before, last] = [ends('2', '17:35'), ends('3', '18:15', { line: 'RB7' })];
    const changes = now(before, { ar: '17:36' }) + now(last, { ar: '18:24' });
    assert.deepEqual(incoming([before, last], changes), { delay: 9, gap: 15, arrived: false });
    assert.deepEqual(incoming([before], changes), { delay: 1, gap: 55, arrived: true });
  });

  it('is none of another operator, platform or time', () => {
    const others = [
      ends('2', '18:15', { owner: 'X2' }),
      ends('3', '18:16', { ar: { at: '18:16', path: 'Zett', platform: '2' } }),
      ends('4', '18:28'),
      ends('5', '17:10'),
      ends('6', '18:14', { dp: { at: '18:18', path: 'Bmitte' } }),
    ];
    const changes = others.map((o) => now(o, { ar: '18:20' })).join('');
    assert.equal(incoming(others, changes), undefined);
  });

  it('is unknown where another train left with it, or DB says nothing of it', () => {
    const last = ends('2', '17:50');
    const changes = now(last, { ar: '17:52' });
    assert.ok(incoming([last], changes));
    assert.equal(incoming([last]), undefined);
    const taken: Stop = { run: '3', from: '18:05', dp: { at: '18:05', path: 'Bmitte' } };
    assert.equal(incoming([last, taken], changes), undefined);
  });
});

describe('where to look for a train', () => {
  const PATH = ['Astadt', 'Bmitte', 'Cdorf', 'Dstadt'];
  const find = (clock: string, more = {}) =>
    lastStop(
      PATH,
      { setsOff: at('17:00'), planned: at('17:40'), late: 0, goneFor: 3, ...more },
      at(clock),
    );

  it('goes by how far along its stops it should be', () => {
    assert.deepEqual(find('17:24'), { name: 'Cdorf', planned: at('17:20') });
    assert.equal(find('17:22')!.name, 'Bmitte');
    assert.equal(find('17:24', { goneFor: 10 })!.name, 'Bmitte');
    assert.equal(find('17:24', { late: 9 })!.name, 'Bmitte');
    // Early is no reason to look further ahead, and there is nothing past the last.
    assert.equal(find('17:22', { late: -5 })!.name, 'Bmitte');
    assert.equal(find('17:59')!.name, 'Dstadt');
  });

  it('has nowhere to look before it sets off, and passes names DB cannot be asked for', () => {
    assert.equal(find('16:59'), null);
    assert.equal(
      lastStop([], { setsOff: at('17:00'), planned: at('17:40'), late: 0, goneFor: 3 }, NOW),
      null,
    );
    const path = ['Astadt', 'Bmitte', 'C/Dorf', 'Dstadt'];
    const when = { setsOff: at('17:00'), planned: at('17:40'), late: 0, goneFor: 3 };
    assert.equal(lastStop(path, when, at('17:24'))!.name, 'Bmitte');
  });
});

// --- whole journeys ----------------------------------------------------------

// Answers are cached by station for the life of the module, so every test has its own.
let base = 8001000;
let suffix = '';
let fetched: string[] = [];
const LETTERS = ['A', 'B', 'C', 'D'];
const NAMES: Record<string, string> = { A: 'Astadt', B: 'Bmitte', C: 'Cdorf', D: 'Dstadt' };
const named = (letter: string) => NAMES[letter] + suffix;
const own = (xml: string) => xml.replace(/Astadt|Bmitte|Cdorf|Dstadt/g, (name) => name + suffix);

function serve(context: TestContext, feed: Record<string, { plan: Stop[]; changes?: string }>) {
  context.mock.timers.enable({ apis: ['Date'], now: NOW });
  context.mock.method(globalThis, 'fetch', (raw: string) => {
    const url = decodeURIComponent(raw);
    fetched.push(url);
    const [, kind, key, day, hour] = /timetable\/(\w+)\/([^/]+)(?:\/(\d+)\/(\d+))?/.exec(url)!;
    const answer = (body: string) => Promise.resolve(new Response(body));
    if (kind === 'station') {
      const letter = LETTERS.find(
        (l) => named(l) === key || String(base + LETTERS.indexOf(l)) === key,
      );
      return answer(
        letter
          ? `<stations><station name="${named(letter)}" eva="${base + LETTERS.indexOf(letter)}"/></stations>`
          : '<stations/>',
      );
    }
    const station = feed[LETTERS[Number(key) - base]];
    if (!station) return Promise.resolve(new Response('', { status: 404 }));
    if (kind === 'fchg') return answer(`<timetable>${own(station.changes ?? '')}</timetable>`);
    const inHour = station.plan.filter((stop) =>
      [stop.ar, stop.dp].some((e) => e && db(e.at).startsWith(day + hour)),
    );
    return answer(`<timetable>${own(inHour.map(planned).join(''))}</timetable>`);
  });
}

beforeEach(() => {
  base += 10;
  suffix = `x${base}`;
  fetched = [];
  setNearbyStations((lon) =>
    Promise.resolve([{ eva: String(base + lon - 10), name: named(LETTERS[lon - 10]) }]),
  );
});
afterEach(() => setNearbyStations(() => Promise.resolve([])));

const place = (letter: string, clock: string) => ({
  name: named(letter),
  lon: 10 + LETTERS.indexOf(letter),
  lat: 52,
  stopId: `de-DELFI_${letter}`,
  scheduled: at(clock),
  actual: at(clock),
  track: null,
  scheduledTrack: null,
  tz: 'Europe/Berlin',
});
const ride = (from: [string, string], to: [string, string], more: Partial<Leg> = {}): Leg => ({
  mode: 'REGIONAL_RAIL',
  transit: true,
  line: 'RB1',
  trainNumber: '1',
  headsign: named(to[0]),
  operator: '',
  colour: null,
  from: place(...from),
  to: place(...to),
  seconds: (+at(to[1]) - +at(from[1])) / 1000,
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
const journey = (...legs: Leg[]): Itinerary => ({
  id: 'x',
  start: legs[0].from.actual!,
  end: legs[legs.length - 1].to.actual!,
  seconds: 0,
  transfers: legs.length - 1,
  legs,
  bikeSeconds: 0,
  direct: false,
  fare: null,
});

/** DB knows it left Bmitte 8 minutes late, and still shows it on time from Cdorf on. */
const FEED = {
  B: { plan: [AT_B], changes: now(AT_B, { ar: '17:57', dp: '17:59' }) },
  C: { plan: [AT_C], changes: now(AT_C, { ar: '18:20', dp: '18:21' }) },
  D: { plan: [AT_D], changes: now(AT_D, { ar: '18:45' }) },
};
const answer = (over: Partial<LateInput>) =>
  predictLate(model, {
    category: 'regional',
    line: 'R9|RB1',
    eva: 0,
    lead: 21,
    hour: 18,
    day: 'weekday',
    shown: 0,
    ends: false,
    ride: 61,
    here: [],
    around: [],
    ...over,
  })!;

describe('estimating a journey', () => {
  it('gives the model’s answer from where the train was last seen, and leaves DB’s times', async (context) => {
    serve(context, FEED);
    const it = journey(ride(['C', '18:21'], ['D', '18:45']));
    const before = structuredClone([it.legs[0].from, it.legs[0].to]);
    assert.equal(await estimateDelays([it], 'ends'), true);
    const { from, to } = it.legs[0].estimate!;
    const leaves = answer({ eva: base + 2, seen: { delay: 8, run: 30 } });
    const arrives = answer({ eva: base + 3, lead: 45, seen: { delay: 8, run: 54 }, ends: true });
    assert.equal(from!.minutes, Math.round(leaves.expected));
    assert.equal(to!.minutes, Math.round(arrives.expected));
    assert.equal(from!.warn, leaves.chance >= 0.8);
    assert.deepEqual([it.legs[0].from, it.legs[0].to], before);
    assert.match(learnedUntil()!, /^\d{4}-\d\d-\d\d$/);
  });

  // 15 minutes late at the stop before, 20 minutes ahead of the rider's.
  const WAS_LATE = {
    plan: [
      {
        ...AT_B,
        ar: { at: '17:44', path: 'Astadt' },
        dp: { at: '17:44', path: 'Cdorf|Dstadt' },
      },
    ],
    changes: now(AT_B, { ar: '17:59', dp: '17:59' }),
  };
  const NEAR: Stop = {
    ...AT_C,
    ar: { at: '18:07', path: 'Astadt|Bmitte' },
    dp: { at: '18:07', path: 'Dstadt' },
  };
  for (const [shows, warn] of [
    ['', true],
    ['18:21', false],
  ] as const)
    it(`${warn ? 'warns of' : 'does not repeat'} a likely delay when DB says ${shows || 'nothing'}`, async (context) => {
      serve(context, {
        B: WAS_LATE,
        C: { plan: [NEAR], changes: shows && now(NEAR, { dp: shows }) },
      });
      const it = journey(ride(['C', '18:07'], ['D', '18:45']));
      await estimateDelays([it], 'ends');
      assert.equal(it.legs[0].estimate!.from!.warn, warn);
      assert.ok(it.legs[0].estimate!.from!.minutes >= 5);
    });

  it('looks further back for a train that has not been where it was looked for', async (context) => {
    // At an even pace it left Bmitte 5 minutes ago, but DB has no word of it there: it is asked
    // for a stop further back, where it left nine minutes late.
    const run = { run: '1', from: '17:30' };
    const start: Stop = { ...run, dp: { at: '17:30', path: 'Bmitte|Cdorf|Dstadt' } };
    const middle: Stop = { ...AT_B, ...run };
    const here: Stop = {
      ...run,
      stop: 3,
      ar: { at: '18:20', path: 'Astadt|Bmitte' },
      dp: { at: '18:20', path: 'Dstadt' },
    };
    serve(context, {
      A: { plan: [start], changes: now(start, { dp: '17:39' }) },
      B: { plan: [middle] },
      C: { plan: [here] },
    });
    const it = journey(ride(['C', '18:20'], ['D', '18:45']));
    await estimateDelays([it], 'ends');
    const want = answer({ eva: base + 2, lead: 20, shown: null, seen: { delay: 9, run: 50 } });
    const unseen = answer({ eva: base + 2, lead: 20, shown: null, ride: 50 });
    assert.notEqual(Math.round(want.expected), Math.round(unseen.expected));
    assert.equal(it.legs[0].estimate!.from!.minutes, Math.round(want.expected));
  });

  it('knows how late the train it is formed from has been so far', async (context) => {
    // Eight minutes late when it left Bmitte, and still on its way.
    const last = { run: '9', from: '17:30' };
    const middle: Stop = {
      ...last,
      stop: 2,
      ar: { at: '17:50', path: 'Astadt' },
      dp: { at: '17:50', path: 'Cdorf' },
    };
    const ends: Stop = { ...last, stop: 3, ar: { at: '18:08', path: 'Astadt|Bmitte' } };
    const starts: Stop = { run: '1', from: '18:15', dp: { at: '18:15', path: 'Dstadt' } };
    serve(context, {
      B: { plan: [middle], changes: now(middle, { ar: '17:58', dp: '17:58' }) },
      C: { plan: [ends, starts], changes: now(ends, { ar: '18:16' }) },
    });
    const it = journey(ride(['C', '18:15'], ['D', '18:45']));
    await estimateDelays([it], 'ends');
    const formed = (seen?: number) =>
      answer({
        eva: base + 2,
        lead: 15,
        shown: null,
        ride: 0,
        incoming: { delay: 8, gap: 7, arrived: false, seen },
      });
    assert.notEqual(Math.round(formed(8).expected), Math.round(formed().expected));
    assert.equal(it.legs[0].estimate!.from!.minutes, Math.round(formed(8).expected));
  });

  it('counts from the time on show where DB plans the train for another minute', async (context) => {
    serve(context, { ...FEED, B: WAS_LATE, C: { plan: [NEAR] } });
    const at07 = journey(ride(['C', '18:07'], ['D', '18:45']));
    const at05 = journey(ride(['C', '18:05'], ['D', '18:45']));
    const at09 = journey(ride(['C', '18:09'], ['D', '18:45']));
    await estimateDelays([at07, at05, at09], 'ends');
    const [same, before, after] = [at07, at05, at09].map((it) => it.legs[0].estimate!.from!);
    assert.equal(before.minutes, same.minutes + 2);
    assert.equal(after.minutes, same.minutes - 2);
    // Sure of five minutes after DB's plan is not sure of five after a later one.
    assert.deepEqual([same.warn, before.warn, after.warn], [true, true, false]);
  });

  it('asks only what a row shows for a list, and every end for an open journey', async (context) => {
    serve(context, FEED);
    const first = ride(['B', '17:51'], ['C', '18:20']);
    const second = ride(['C', '18:21'], ['D', '18:45']);
    const it = journey(first, second);
    await estimateDelays([it], 'ends');
    // The first has left: closer than five minutes, DB knows better.
    assert.equal(first.estimate, undefined);
    assert.equal(second.estimate!.from, null);
    assert.ok(second.estimate!.to);
    await estimateDelays([it], 'all');
    assert.ok(first.estimate!.to && second.estimate!.from && second.estimate!.to);
  });

  it('says nothing of an arrival where the train waits long after it', async (context) => {
    const waits: Stop = { ...AT_C, dp: { at: '18:26', path: 'Dstadt' } };
    serve(context, { ...FEED, C: { plan: [waits], changes: now(waits, { ar: '18:20' }) } });
    const it = journey(ride(['B', '17:51'], ['C', '18:20']));
    assert.equal(await estimateDelays([it], 'all'), false);
  });

  it('keeps no old estimate for a train that has none now', async (context) => {
    serve(context, FEED);
    const old = { from: { minutes: 9, warn: true }, to: { minutes: 9, warn: true } };
    const cancelled = ride(['C', '18:21'], ['D', '18:45'], { cancelled: true, estimate: old });
    const far = ride(['C', '20:21'], ['D', '20:45'], { estimate: old });
    const bus = ride(['C', '18:21'], ['D', '18:45'], { mode: 'BUS', estimate: old });
    assert.equal(
      await estimateDelays(
        [cancelled, far, bus].map((l) => journey(l)),
        'all',
      ),
      false,
    );
    for (const leg of [cancelled, far, bus]) assert.equal(leg.estimate, undefined);
    assert.ok(
      !fetched.some((url) => url.includes(`/plan/${base + 1}/`)),
      'and asks nothing for it',
    );
  });

  it('does without when DB does not answer', async (context) => {
    serve(context, {});
    const it = journey(ride(['C', '18:21'], ['D', '18:45']));
    assert.equal(await estimateDelays([it], 'all'), false);
  });
});

describe('when an estimate holds', () => {
  const leg = ride(['C', '18:21'], ['D', '18:45'], {
    estimate: { from: { minutes: 3, warn: false }, to: { minutes: 4, warn: false } },
    dbLive: { from: true, to: true },
  });

  it('is from an hour to five minutes before', () => {
    assert.equal(currentEstimate(leg, 'from', at('18:16'))!.minutes, 3);
    assert.equal(currentEstimate(leg, 'from', at('18:17')), null);
    assert.equal(currentEstimate(leg, 'to', at('18:17'))!.minutes, 4);
    assert.equal(currentEstimate(leg, 'from', at('17:20')), null);
    assert.equal(currentEstimate({ ...leg, cancelled: true }, 'to', at('18:17')), null);
  });

  it('is announced for a covered train further ahead, and for no other', () => {
    const later = (over: Partial<Leg>, clock = '17:00') =>
      estimateLater(journey({ ...leg, ...over }), at(clock));
    assert.equal(later({}), true);
    assert.equal(later({}, '17:30'), false);
    assert.equal(later({ mode: 'HIGHSPEED_RAIL' }), false);
    assert.equal(later({ dbLive: undefined }), false);
    assert.equal(later({ cancelled: true }), false);
  });
});

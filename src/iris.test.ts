import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  dbInstant,
  dbStationNames,
  dbTime,
  joinTrains,
  lookUpTrain,
  matchTrain,
  nameIsShared,
  platformMoved,
  readTrains,
  runOf,
  sameTrack,
  setNearbyStations,
  stationsNear,
  usualTimes,
  type RawTrain,
  type WantedTrain,
} from './iris.ts';

const changesOf = (xml: string) =>
  new Map(readTrains(xml).map((train): [string, RawTrain] => [train.id, train]));
const joined = (plan: string, changes = '') => joinTrains(readTrains(plan), changesOf(changes));

const PLAN = `<?xml version='1.0' encoding='UTF-8'?><timetable station='Braunschweig Hbf'>
<s id="a-2612231500-1"><tl f="N" t="p" o="WFB" c="WFB" n="95784"/><dp pt="2612231817" pp="5" l="RE60" ppth="Vechelde|Hannover Hbf|Rheine"/></s>
<s id="-b-2612231500-1"><tl c="ERB" n="1"/><dp pt="2612231817" pp="2" l="RB40" ppth="Helmstedt|Burg(Magdeburg)"/></s>
</timetable>`;
const re60: WantedTrain = {
  line: 'RE60',
  number: null,
  time: '2612231817',
  towards: ['Rheine Bahnhof'],
};

/** Two portions leave Hannover coupled: all but the number and the end agree. */
const SPLIT = `<timetable>
<s id="c-2612231500-4"><tl c="ICE" n="844"/><dp pt="2612231931" pp="12" wings="d-2612231500" ppth="Bielefeld Hbf|Hamm(Westf)Hbf|Köln Hbf"/></s>
<s id="d-2612231500-4"><tl c="ICE" n="854"/><dp pt="2612231931" pp="12" ppth="Bielefeld Hbf|Hamm(Westf)Hbf|Köln Hbf"/></s>
<s id="e-2612231500-9"><tl c="ICE" n="643"/><dp pt="2612231931" pp="9" ppth="Berlin Hbf"/></s>
</timetable>`;
const ice = (number: string | null): WantedTrain => ({
  line: number ? `ICE ${number}` : 'ICE',
  number,
  time: '2612231931',
  towards: ['Köln Hbf'],
});

describe('station names and platforms', () => {
  it('spells a station the way DB does', () => {
    assert.deepEqual(dbStationNames('Braunschweig, Hauptbahnhof'), ['Braunschweig Hbf']);
    assert.deepEqual(dbStationNames('Vechelde, Bahnhof'), ['Vechelde']);
    assert.ok(dbStationNames('Frankfurt (Main) Hauptbahnhof').includes('Frankfurt(Main)Hbf'));
    assert.ok(dbStationNames('Frankfurt (Main) Hauptwache').includes('Frankfurt(M)Hauptwache'));
    assert.deepEqual(dbStationNames('Schwelm Bf.'), ['Schwelm']);
  });

  it('matches a station by position, and only for DB numbers', () => {
    const at = (lon: number, lat: number, uicRef: string) => ({
      at: [lon, lat] as [number, number],
      uicRef,
      name: uicRef,
    });
    const stations = [
      at(8.9345, 52.2903, '8000252'),
      at(8.9346, 52.2904, ''),
      at(9.741, 52.3766, '8000152'),
    ];
    assert.deepEqual(stationsNear(stations, 8.9347, 52.2901), [
      { eva: '8000252', name: '8000252' },
    ]);
  });

  it('knows a name that two places have', () => {
    const stations: { name: string; at: [number, number] }[] = [
      { name: 'Stelle', at: [9.2, 48.76] },
      { name: 'Stelle', at: [10.11, 53.39] },
      { name: 'Hannover Hauptbahnhof', at: [9.74, 52.37] },
      { name: 'Hannover Hbf', at: [9.742, 52.377] },
    ];
    assert.equal(nameIsShared(stations, { name: 'Stelle', lon: 9.2, lat: 48.76 }), true);
    assert.equal(nameIsShared(stations, { name: 'Hannover Hbf', lon: 9.741, lat: 52.376 }), false);
    const enz = { name: 'Vaihingen (Enz)', lon: 8.96, lat: 48.95 };
    const towns = [...stations, { name: 'Vaihingen', at: [9.11, 48.73] as [number, number] }];
    assert.equal(nameIsShared(towns, enz), false);
  });

  it('tells a move from another spelling', () => {
    for (const [a, b] of [
      ['Gl.14', '14'],
      ['Gleis 7', '7'],
      ['14 D-F', '14'],
      ['4 Süd', '4'],
      ['3 a', '3a'],
      ['UB3', 'ub3'],
    ])
      assert.equal(platformMoved(a, b), false, `${a} / ${b}`);
    for (const [a, b] of [
      ['1a', '1'],
      ['14 A-C', '14 D-F'],
      ['4 Süd', '4 Nord'],
      ['14', '4'],
    ])
      assert.equal(platformMoved(a, b), true, `${a} / ${b}`);
    assert.equal(sameTrack('14 A-C', '14 D-F'), true);
    assert.equal(sameTrack('1a', '1'), false);
  });
});

describe('DB times', () => {
  it('writes a time on the German clock', () => {
    assert.equal(dbTime(new Date('2026-12-23T17:17:00Z')), '2612231817');
    assert.equal(dbTime(new Date('2026-07-01T22:05:00Z')), '2607020005');
  });

  it('reads a time back, summer, winter and past midnight', () => {
    const read = (time: string, near: string) => dbInstant(time, new Date(near))?.toISOString();
    assert.equal(read('2612231817', '2026-12-23T17:00:00Z'), '2026-12-23T17:17:00.000Z');
    assert.equal(read('2607020005', '2026-07-01T21:50:00Z'), '2026-07-01T22:05:00.000Z');
  });

  it('takes the nearer of the two hours when the clocks go back', () => {
    const read = (near: string) => dbInstant('2610250205', new Date(near))?.toISOString();
    // Due 02:50 summer time and 15 minutes late is 02:05 winter time.
    assert.equal(read('2026-10-25T00:50:00Z'), '2026-10-25T01:05:00.000Z');
    assert.equal(read('2026-10-25T00:00:00Z'), '2026-10-25T00:05:00.000Z');
  });

  it('has no instant for a time no clock shows', () => {
    assert.equal(dbInstant('2603290230', new Date('2026-03-29T01:00:00Z')), null);
    assert.equal(dbInstant('', new Date()), null);
  });

  it('reads the usual platform from either day around now', () => {
    const now = new Date('2026-12-23T17:00:00Z');
    assert.deepEqual(usualTimes('2612301917', now), ['2612231917', '2612221917']);
    assert.deepEqual(usualTimes('2612301617', now), ['2612241617', '2612231617']);
  });
});

describe('reading the feed', () => {
  it('tells who runs a train, its class, and whether the timetable has it', () => {
    const [re60, erb] = joined(PLAN);
    assert.deepEqual([re60.owner, re60.flag, re60.planned], ['WFB', 'N', true]);
    assert.deepEqual([erb.owner, erb.flag], ['', '']);
    const extra = '<s id="z-2612231500-1"><tl c="RE" n="2"/><dp pt="2612231820" ps="a"/></s>';
    const added = joined(PLAN, extra).find((train) => train.id.startsWith('z'));
    assert.equal(added?.planned, false);
  });

  it('knows a run, when it sets off and which stop this is by the id', () => {
    assert.deepEqual(runOf('-7342652457950091174-2612250052-12'), {
      run: '-7342652457950091174-2612250052',
      start: '2612250052',
      stop: 12,
    });
    assert.equal(runOf('x-1'), null);
  });

  const event = (changes: string) =>
    joined(PLAN, `<timetable><s id="a-2612231500-1" eva="8000049">${changes}</s></timetable>`)[0];

  it('puts changes over the plan', () => {
    const { dp } = event('<dp ct="2612231829" cp="7" l="RE60"><m id="x" t="f" c="2000"/></dp>');
    assert.equal(dp?.plannedPlatform, '5');
    assert.equal(dp?.platform, '7');
    assert.equal(dp?.expected, '2612231829');
    assert.equal(dp?.live, true);
    assert.equal(dp?.cancelled, false);
  });

  it('keeps the planned platform when the changed one is empty', () => {
    assert.equal(event('<dp cp="" ct="2612231817" l=""/>').dp?.platform, '5');
    assert.equal(event('<dp cp="" ct="2612231817" l=""/>').dp?.line, 'RE60');
  });

  it('has no departure for a train cut short here, nor an arrival where it now begins', () => {
    const xml = (tag: string) => `<timetable><s id="x-2612231500-101" eva="8098160">
      <tl c="ICE" n="651"/><${tag} ppth="Berlin Ostbahnhof" cpth="" ps="a" pt="2612232017"/>
      </s></timetable>`;
    assert.equal(joined('', xml('dp'))[0].dp, null);
    assert.equal(joined('', xml('ar'))[0].ar, null);
  });

  it('does not have a train leave before it comes', () => {
    const late = event('<ar pt="2612231815" ct="2612231840"/>').dp;
    assert.equal(late?.expected, '2612231840');
    assert.equal(late?.live, true);
    const early = event('<ar pt="2612231815" ct="2612231816"/>').dp;
    assert.equal(early?.expected, null);
  });

  it('does not take silence for being on time', () => {
    const [train] = joined(PLAN);
    assert.equal(train.dp?.expected, null);
    assert.equal(train.dp?.live, false);
  });

  it('knows a cancellation, and one taken back', () => {
    assert.equal(event('<dp cs="c" clt="2612231700" cpth=""/>').dp?.cancelled, true);
    assert.equal(event('<dp cs="p" clt="2612231700"/>').dp?.cancelled, false);
    assert.equal(event('<ar cs="c"/><dp ct="2612231817"/>').dp?.cancelled, false);
  });

  it('gives the latest reason, without those deleted', () => {
    const m = (id: string, c: string, ts: string, more = '') =>
      `<m id="${id}" t="d" c="${c}" ts="${ts}" ${more}/>`;
    const reason = (...m: string[]) => event(`<dp ct="2612231829">${m.join('')}</dp>`).dp?.reason;
    assert.equal(reason(m('2', '43', '2612231810'), m('1', '36', '2612231700')), '43');
    assert.equal(
      reason(
        m('1', '36', '2612231700'),
        m('2', '43', '2612231810'),
        m('2', '43', '2612231815', 'del="1"'),
      ),
      '36',
    );
    assert.equal(reason('<m id="3" t="f" c="1000" ts="2612231810"/>'), null);
  });

  it('drops the quality notes an all-clear takes back', () => {
    const q = (id: string, c: string, ts: string) => `<m id="${id}" t="q" c="${c}" ts="${ts}"/>`;
    const quality = (...m: string[]) => event(`<dp>${m.join('')}</dp>`).dp?.quality;
    assert.deepEqual(quality(q('1', '85', '1'), q('2', '91', '2')), ['85', '91']);
    assert.deepEqual(quality(q('1', '85', '1'), q('2', '88', '2'), q('3', '91', '3')), ['91']);
  });

  it('keeps disruptions apart from the stops, without those deleted', () => {
    const h = (id: string, more = '') =>
      `<m id="${id}" t="h" from="2612231049" to="2612232040" cat="POLIZEIEINSATZ" ts="1" ${more}/>`;
    assert.deepEqual(event(`${h('1')}${h('2', 'del="1"')}<dp ct="2612231829"/>`).disruptions, [
      { category: 'POLIZEIEINSATZ', from: '2612231049', to: '2612232040' },
    ]);
  });

  it('finds an added train and the number of the one it replaces', () => {
    const trains = joined(
      PLAN,
      `<timetable><s id="z-2612231750-1" eva="1"><dp ppth="Wunstorf|Bremen Hbf" pp="12" ct="2612231755" pt="2612231750" l="RE8"/><tl c="RE" n="70212"/><ref><tl c="RE" n="14048"/></ref></s>
       <s id="other-2612231200-1" eva="1"><dp ct="2612231203"/></s></timetable>`,
    );
    assert.equal(trains.length, 3);
    assert.deepEqual(trains[2].numbers, ['70212', '14048']);
    assert.equal(trains[2].dp?.platform, '12');
    const want = { line: 'RE8', number: '14048', time: '2612231750', towards: ['Bremen Hbf'] };
    assert.equal(matchTrain(trains, 'dp', want)?.id, 'z-2612231750-1');
  });

  it('names where a train cut short now ends', () => {
    assert.equal(event('<dp cpth="Vechelde|Hannover Hbf"/>').dp?.terminus, 'Hannover Hbf');
    assert.equal(event('<dp ct="2612231829"/>').dp?.terminus, 'Rheine');
  });
});

describe('matching a train', () => {
  const found = (xml: string, want: WantedTrain, side: 'ar' | 'dp' = 'dp') =>
    matchTrain(joined(xml), side, want)?.numbers[0] ?? null;

  it('tells the portions of a split train apart by number', () => {
    assert.equal(found(SPLIT, ice('844')), '844');
    assert.equal(found(SPLIT, ice('854')), '854');
  });

  it('leaves it open which portion is meant without a number', () => {
    assert.equal(found(SPLIT, ice(null)), null);
  });

  it('does not guess from the line when DB does not know the number', () => {
    assert.equal(found(PLAN, { ...re60, number: '95786' }), null);
    assert.equal(found(PLAN, { ...re60, number: '95784' }), '95784');
  });

  it('does not trust a number alone, which another feed may use for its own', () => {
    const want = { line: 'S7', number: '844', time: '2612231931', towards: ['Ahrensfelde'] };
    assert.equal(found(SPLIT, want), null);
  });

  it('takes a train planned minutes apart only if number, line and way agree', () => {
    const want = { ...ice('844'), time: '2612231936' };
    assert.equal(found(SPLIT, want), '844');
    assert.equal(found(SPLIT, { ...want, time: '2612231937' }), null);
    assert.equal(found(SPLIT, { ...want, line: 'S7' }), null);
    assert.equal(found(SPLIT, { ...want, towards: ['Berlin Hbf'] }), null);
    // Without a number the minute is most of what there is to go by.
    assert.equal(found(PLAN, { ...re60, time: '2612231818' }), null);
  });

  it('counts the minutes apart across midnight', () => {
    const late = SPLIT.replaceAll('2612231931', '2612232358');
    assert.equal(found(late, { ...ice('844'), time: '2612240002' }), '844');
  });

  it('prefers the planned minute, and takes neither of two trains near it', () => {
    const twice = (a: string, b: string) =>
      `${SPLIT.replace('2612231931', a)}<s id="f-1"><tl c="ICE" n="844"/><dp pt="${b}" pp="3" ppth="Köln Hbf"/></s>`;
    const id = (xml: string) => matchTrain(joined(xml), 'dp', ice('844'))?.id;
    assert.equal(id(twice('2612231931', '2612231933')), 'c-2612231500-4');
    assert.equal(id(twice('2612231929', '2612231933')), undefined);
  });

  describe('when DB runs another train in place of one', () => {
    const want = { ...re60, number: '95784' };
    const original = (body: string) => `<s id="a-2612231500-1">${body}</s>`;
    const standIn = (body: string) =>
      `<s id="r-2612231817-1"><tl c="WFB" n="98400"/><ref><tl c="WFB" n="95784"/></ref>${body}</s>`;
    const runs = '<dp pt="2612231817" ct="2612231817" l="RE60" ppth="Vechelde|Rheine"/>';
    const id = (changes: string) => matchTrain(joined(PLAN, changes), 'dp', want)?.id ?? null;

    it('takes the one that runs', () => {
      assert.equal(id(original('<dp cs="c"/>') + standIn(runs)), 'r-2612231817-1');
    });
    it('takes the original if neither runs', () => {
      const cancelled = runs.replace('ct=', 'cs="c" ct=');
      assert.equal(id(original('<dp cs="c"/>') + standIn(cancelled)), 'a-2612231500-1');
    });
    it('leaves it open while both run', () => {
      assert.equal(id(standIn(runs)), null);
    });
  });

  it('needs the line and a stop on the way to agree without a number', () => {
    assert.equal(found(PLAN, re60), '95784');
    assert.equal(found(PLAN, { ...re60, line: 'RE70' }), null);
    assert.equal(found(PLAN, { ...re60, towards: ['Goslar'] }), null);
    assert.equal(found(PLAN, re60, 'ar'), null);
  });

  it('does not take a bus for the train it replaces', () => {
    const bus = PLAN.replace('c="WFB"', 'c="Bus"');
    assert.equal(found(bus, { ...re60, number: '95784' }), null);
    assert.equal(found(bus, re60), null);
  });

  it('accepts a feed name that adds a square to the town', () => {
    assert.equal(found(PLAN, { ...re60, towards: ['Vechelde Marktplatz/Bahnhof'] }), '95784');
  });

  it('knows a terminus the feed abbreviates', () => {
    const xml = `<s id="c-1"><tl c="RB" n="1"/><dp pt="2612231919" pp="3a" l="RB44" ppth="Salzgitter-Thiede|Salzgitter-Lebenstedt"/></s>`;
    const rb44 = { line: 'RB44', number: null, time: '2612231919' };
    assert.equal(found(xml, { ...rb44, towards: ['SZ-Lebenstedt, Bahnhof'] }), '1');
    assert.equal(found(xml, { ...rb44, towards: ['Lebenstedt Süd'] }), null);
  });

  it('knows a station by the spellings of the regional feeds', () => {
    for (const [stop, name] of [
      ['München Marienplatz', 'Marienplatz'],
      ['Düsseldorf-Benrath', 'Düsseldorf-Benrath S'],
      ['Köln-Worringen', 'Köln Worringen S-Bahn'],
      ['Düsseldorf Völklinger Str.', 'Düsseldorf Völklinger Straße'],
      ['Frankfurt(M)Hauptwache', 'Frankfurt (Main) Hauptwache'],
      ['Frankfurt Hbf (tief)', 'Frankfurt (Main) Hauptbahnhof tief'],
      ['Frankfurt(M) Flughafen Fernbf', 'Frankfurt am Main Flughafen Fernbahnhof'],
    ]) {
      const xml = `<s id="s-1"><tl c="S" n="1"/><dp pt="2612231919" pp="1" l="S8" ppth="${stop}|Ende"/></s>`;
      const want = { line: 'S8', number: null, time: '2612231919', towards: [name] };
      assert.equal(found(xml, want), '1', name);
      assert.equal(found(xml, { ...want, towards: ['Neustadt'] }), null);
    }
  });

  it('does not take one town or airport for another', () => {
    const xml = `<s id="d-1"><tl c="RE" n="1"/><dp pt="2612231919" pp="1" l="RE1" ppth="Frankfurt(Oder)|Hamburg|Hannover Flughafen"/></s>`;
    for (const name of ['Frankfurt (Main) Hauptbahnhof', 'Hamburg-Harburg', 'Frankfurt Flughafen'])
      assert.equal(
        found(xml, { line: 'RE1', number: null, time: '2612231919', towards: [name] }),
        null,
      );
  });
});

describe('looking a train up', () => {
  const station = { name: 'Braunschweig Hbf', lon: 10.54, lat: 52.25 };
  const at = (eva: string) =>
    setNearbyStations(() => Promise.resolve([{ eva, name: station.name }]));
  /** DB's own name for the number, which has to agree. */
  const NAMED = '<stations><station name="Braunschweig Hbf" eva="1"/></stations>';
  const want = { line: 'RE60', number: null, towards: ['Rheine'] };
  afterEach(() => setNearbyStations(() => Promise.resolve([])));

  it('has no answer when the change list cannot be read', async (context) => {
    at('8000003');
    context.mock.method(globalThis, 'fetch', (url: string) =>
      Promise.resolve(
        url.includes('/station/')
          ? new Response(NAMED)
          : url.includes('/plan/8000003/')
            ? new Response(PLAN)
            : new Response('', { status: 500 }),
      ),
    );
    context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T17:00:00Z') });
    const due = new Date('2026-12-23T17:17:00Z');
    assert.equal(await lookUpTrain(station, 'dp', { ...want, at: due }).catch(() => null), null);
  });

  it('looks into the next hour for a train planned minutes apart', async (context) => {
    at('8000006');
    const asked: string[] = [];
    context.mock.method(globalThis, 'fetch', (url: string) => {
      asked.push(url);
      const body = url.includes('/station/')
        ? NAMED
        : url.includes('/plan/8000006/261223/18')
          ? PLAN.replaceAll('2612231817', '2612231801')
          : '<timetable/>';
      return Promise.resolve(new Response(body));
    });
    const due = new Date('2026-12-23T16:58:00Z');
    const found = await lookUpTrain(station, 'dp', { ...want, number: '95784', at: due });
    assert.equal(found?.kind === 'live' && found.event.planned, '2612231801');
    assert.equal(asked.filter((url) => url.includes('/plan/')).length, 2);
  });

  it('asks by the name on the map where the feed has one of its own', async (context) => {
    // The map's number is another register's, so only the name is left.
    setNearbyStations(() => Promise.resolve([{ eva: '8008117', name: 'Düsseldorf-Benrath' }]));
    context.mock.method(globalThis, 'fetch', (url: string) => {
      const wanted = decodeURIComponent(url);
      const body = wanted.endsWith('/station/8008117')
        ? '<stations><station name="Anderswo" eva="8008117"/></stations>'
        : wanted.endsWith('/station/Düsseldorf-Benrath')
          ? '<stations><station name="Düsseldorf-Benrath" eva="8001584"/></stations>'
          : url.includes('/plan/8001584/')
            ? PLAN
            : '<timetable/>';
      return Promise.resolve(new Response(body));
    });
    const benrath = { name: 'D-Benrath S', lon: 6.87, lat: 51.16 };
    const due = new Date('2026-12-23T17:17:00Z');
    const seen = await lookUpTrain(benrath, 'dp', { ...want, at: due });
    assert.equal(seen?.kind === 'live' && seen.train.numbers[0], '95784');
  });

  it('takes no DB number for a station abroad', async (context) => {
    const asked: string[] = [];
    context.mock.method(globalThis, 'fetch', (url: string) => {
      asked.push(url);
      return Promise.resolve(
        new Response('<stations><station name="Basel SBB" eva="8500010"/></stations>'),
      );
    });
    const basel = { name: 'Basel SBB', lon: 7.59, lat: 47.55 };
    const due = new Date('2026-12-23T17:17:00Z');
    assert.equal(await lookUpTrain(basel, 'dp', { ...want, at: due }), null);
    assert.ok(asked.every((url) => url.includes('/station/')));
  });

  it('asks for a document once, however many trains are looked up', async (context) => {
    at('8000004');
    const asked: string[] = [];
    context.mock.method(globalThis, 'fetch', (url: string) => {
      asked.push(url);
      const body = url.includes('/station/')
        ? NAMED
        : url.includes('/plan/')
          ? PLAN
          : '<timetable/>';
      return Promise.resolve(new Response(body));
    });
    const due = new Date('2026-12-23T17:17:00Z');
    const found = await Promise.all(
      [1, 2, 3].map(() => lookUpTrain(station, 'dp', { ...want, at: due })),
    );
    assert.ok(found.every((f) => f?.kind === 'live'));
    assert.equal(asked.length, new Set(asked).size);
    assert.equal(asked.length, 3);
  });

  it('gives the usual platform beyond the published timetable', async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T17:00:00Z') });
    at('8000001');
    context.mock.method(globalThis, 'fetch', (url: string) =>
      Promise.resolve(
        url.includes('/plan/8000001/261223/18')
          ? new Response(PLAN)
          : url.includes('/station/')
            ? new Response(NAMED)
            : new Response('<timetable/>', { status: url.includes('/fchg/') ? 200 : 404 }),
      ),
    );
    // Its number that day may be another one; line and way are what is usual.
    const due = new Date('2026-12-30T17:17:00Z');
    assert.deepEqual(await lookUpTrain(station, 'dp', { ...want, number: '95999', at: due }), {
      kind: 'usual',
      platform: '5',
    });
  });
});

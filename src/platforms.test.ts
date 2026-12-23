import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  dbStationNames,
  dbTime,
  fillPlatforms,
  findChange,
  fillDeparturePlatforms,
  findPlatform,
  lookUpPlatform,
  numbersNear,
  setStationNumbers,
  usualTimes,
} from './platforms.ts';
import type { Departure } from './live.ts';
import type { Itinerary } from './routing.ts';

const PLAN = `<?xml version='1.0' encoding='UTF-8'?><timetable station='Braunschweig Hbf'>
<s id="a-1"><tl c="WFB" n="95784"/><dp pt="2612231817" pp="5" l="RE60" ppth="Vechelde|Hannover Hbf|Rheine"/></s>
<s id="b-1"><tl c="ERB" n="1"/><dp pt="2612231817" pp="2" l="RB40" ppth="Helmstedt|Burg(Magdeburg)"/></s>
</timetable>`;
const CHANGES = `<timetable><s id="a-1" eva="8000049"><dp cp="7"><m id="x"/></dp></s></timetable>`;
const train = { line: 'RE60', time: '2612231817', towards: ['Rheine Bahnhof'] };

describe('DB platforms', () => {
  afterEach(() => setStationNumbers(() => Promise.resolve([])));

  it('spells a station the way DB does', () => {
    assert.deepEqual(dbStationNames('Braunschweig, Hauptbahnhof'), ['Braunschweig Hbf']);
    assert.deepEqual(dbStationNames('Vechelde, Bahnhof'), ['Vechelde']);
    assert.ok(dbStationNames('Frankfurt (Main) Hauptbahnhof').includes('Frankfurt(Main)Hbf'));
  });

  it('writes a time on the German clock', () => {
    assert.equal(dbTime(new Date('2026-12-23T17:17:00Z')), '2612231817');
    assert.equal(dbTime(new Date('2026-07-01T22:05:00Z')), '2607020005');
  });

  it('needs the line, the minute and a stop on the way to agree', () => {
    assert.deepEqual(findPlatform(PLAN, 'dp', train), { id: 'a-1', platform: '5' });
    assert.equal(findPlatform(PLAN, 'dp', { ...train, time: '2612231917' }), null);
    assert.equal(findPlatform(PLAN, 'dp', { ...train, line: 'RE70' }), null);
    assert.equal(findPlatform(PLAN, 'dp', { ...train, towards: ['Goslar'] }), null);
    assert.equal(findPlatform(PLAN, 'ar', train), null);
  });

  it('reads a moved platform', () => {
    assert.equal(findChange(CHANGES, 'dp', 'a-1'), '7');
    assert.equal(findChange(CHANGES, 'ar', 'a-1'), null);
  });

  it('fills a German train that has none, with its change', async (context) => {
    context.mock.method(globalThis, 'fetch', (url: string) => {
      const body = url.includes('/station/Braunschweig')
        ? '<stations><station name="Braunschweig Hbf" eva="8000049"/></stations>'
        : url.includes('/plan/8000049/261223/18')
          ? PLAN
          : url.includes('/fchg/8000049')
            ? CHANGES
            : '<stations/>';
      return Promise.resolve(new Response(body));
    });
    const scheduled = new Date('2026-12-23T17:17:00Z');
    const from = {
      name: 'Braunschweig, Hauptbahnhof',
      stopId: 'de-DELFI_de:03101:178',
      scheduled,
      track: null as string | null,
      scheduledTrack: null,
    };
    const to = { ...from, name: 'Rheine Bahnhof', stopId: 'de-VBN_1' };
    const itineraries = [
      { legs: [{ mode: 'REGIONAL_RAIL', line: 'RE60', headsign: 'Rheine Bahnhof', from, to }] },
    ] as unknown as Itinerary[];

    assert.equal(await fillPlatforms(itineraries), true);
    assert.equal(from.track, '7');
    assert.equal(from.scheduledTrack, '5');
    assert.equal(to.track, null);
  });

  it('matches a station by position, and by name only for German numbers', () => {
    const stations = [
      { at: [8.9345, 52.2903] as [number, number], uicRef: '8000252' },
      { at: [8.9346, 52.2904] as [number, number], uicRef: '' },
      { at: [9.741, 52.3766] as [number, number], uicRef: '8000152' },
    ];
    assert.deepEqual(numbersNear(stations, 8.9347, 52.2901), ['8000252']);
  });

  it('accepts a feed name that adds a square to the town', () => {
    const towards = ['Vechelde Marktplatz/Bahnhof'];
    assert.equal(findPlatform(PLAN, 'dp', { ...train, towards })?.platform, '5');
  });

  it('knows a terminus the feed abbreviates', () => {
    const xml = `<s id="c-1"><tl c="RB" n="1"/><dp pt="2612231919" pp="3a" l="RB44" ppth="Salzgitter-Thiede|Salzgitter-Lebenstedt"/></s>`;
    const rb44 = { line: 'RB44', time: '2612231919' };
    const found = (name: string) => findPlatform(xml, 'dp', { ...rb44, towards: [name] });
    assert.equal(found('SZ-Lebenstedt, Bahnhof')?.platform, '3a');
    assert.equal(found('Lebenstedt Süd'), null);
  });

  it('reads the usual platform from either day around now', () => {
    const now = new Date('2026-12-23T17:00:00Z');
    assert.deepEqual(usualTimes('2612301917', now), ['2612231917', '2612221917']);
    assert.deepEqual(usualTimes('2612301617', now), ['2612241617', '2612231617']);
  });

  it('does not take one town or airport for another', () => {
    const xml = `<s id="d-1"><tl c="RE" n="1"/><dp pt="2612231919" pp="1" l="RE1" ppth="Frankfurt(Oder)|Hamburg|Hannover Flughafen"/></s>`;
    const found = (name: string) =>
      findPlatform(xml, 'dp', { line: 'RE1', time: '2612231919', towards: [name] });
    assert.equal(found('Frankfurt (Main) Hauptbahnhof'), null);
    assert.equal(found('Hamburg-Harburg'), null);
    assert.equal(found('Frankfurt Flughafen'), null);
  });

  it('shows nothing when the change list cannot be read', async (context) => {
    setStationNumbers(() => Promise.resolve(['8000003']));
    context.mock.method(globalThis, 'fetch', (url: string) =>
      Promise.resolve(
        url.includes('/plan/8000003/') ? new Response(PLAN) : new Response('', { status: 500 }),
      ),
    );
    const at = new Date('2026-12-23T17:17:00Z');
    const station = { name: 'Braunschweig Hbf', lon: 10.54, lat: 52.25 };
    const looked = lookUpPlatform(station, 'dp', { line: 'RE60', at, towards: ['Rheine'] });
    await assert.rejects(looked);
  });

  it('marks a train beyond the published timetable as usual', async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T17:00:00Z') });
    setStationNumbers(() => Promise.resolve(['8000001']));
    context.mock.method(globalThis, 'fetch', (url: string) =>
      Promise.resolve(
        url.includes('/plan/8000001/261223/18')
          ? new Response(PLAN)
          : new Response('', { status: 404 }),
      ),
    );
    const at = new Date('2026-12-30T17:17:00Z');
    const station = { name: 'Braunschweig Hbf', lon: 10.54, lat: 52.25 };
    assert.deepEqual(
      await lookUpPlatform(station, 'dp', { line: 'RE60', at, towards: ['Rheine'] }),
      { track: '5', scheduledTrack: null, usual: true },
    );
  });

  it('fills a departure board, whose lines carry a trip number', async (context) => {
    context.mock.method(globalThis, 'fetch', (url: string) =>
      Promise.resolve(
        url.includes('/plan/8000002/261223/18')
          ? new Response(PLAN)
          : new Response('<timetable/>', { status: url.includes('/fchg/') ? 200 : 404 }),
      ),
    );
    setStationNumbers(() => Promise.resolve(['8000002']));
    const departures = [
      {
        line: 'RE60 (95784)',
        headsign: 'Rheine Bahnhof',
        scheduled: new Date('2026-12-23T17:17:00Z'),
        track: null,
        lineModes: ['regional'],
      },
    ] as unknown as Departure[];
    const station = { name: 'Braunschweig Hbf', lon: 10.54, lat: 52.25 };

    assert.equal(await fillDeparturePlatforms(departures, station), true);
    assert.equal(departures[0].track, '5');
  });
});

/**
 * The DB timetable endpoint as it is today. It is no documented public API, so
 * this is how a change to it is noticed. Needs the network: `npm run test:db`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { liveBoard } from './db-live.ts';
import {
  dbInstant,
  dbTime,
  isTrain,
  joinTrains,
  lineName,
  lookUpTrain,
  matchTrain,
  readTrains,
  trainsIn,
  type RawTrain,
} from './iris.ts';
import { requestDbTimetable } from './live.ts';

const skip = process.env.DB_LIVE ? false : 'set DB_LIVE=1 to call Deutsche Bahn';
/** Hannover Hbf: busy enough to have trains at any hour. */
const EVA = '8000152';
const HANNOVER = { name: 'Hannover Hbf', lon: 9.741, lat: 52.3766 };
const soon = () => dbTime(new Date(Date.now() + 3600_000)).slice(0, 8);

/** Attributes as they stand in the document, read without the code under test. */
const count = (xml: string, pattern: RegExp) => [...xml.matchAll(pattern)].length;

/** A departure in the coming hour that can be asked for like a feed would. */
async function someDeparture() {
  const trains = await trainsIn(EVA, soon());
  const train = trains.find(
    (t) => isTrain(t) && t.numbers.length && t.dp?.plannedPlatform && t.dp.path.length,
  );
  assert.ok(train?.dp, 'no departure with a platform in the timetable');
  const { dp } = train;
  const want = {
    line: lineName(train, dp),
    number: train.numbers[0],
    time: dp.planned!,
    towards: [dp.path.at(-1)!],
  };
  return { trains, train, want };
}

describe('DB timetable endpoint', { skip }, () => {
  it('lets a browser on another origin call it', async () => {
    const res = await fetch(`https://iris.noncd.db.de/iris-tts/timetable/station/${EVA}`, {
      headers: { origin: 'https://jnslmk.github.io' },
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  });

  it('finds a station by name and by number', async () => {
    assert.match(await requestDbTimetable('/station/Minden(Westf)'), /eva="8000252"/);
    assert.match(await requestDbTimetable('/station/8000252'), /name="Minden\(Westf\)"/);
  });

  it('publishes a timetable we read in full', async () => {
    const hour = soon();
    const xml = await requestDbTimetable(`/plan/${EVA}/${hour.slice(0, 6)}/${hour.slice(6)}`);
    const trains = joinTrains(readTrains(xml), new Map());
    assert.equal(trains.length, count(xml, /<s id=/g));
    assert.equal(trains.filter((t) => t.dp?.planned).length, count(xml, /<dp [^>]*\bpt="/g));
    assert.ok(trains.every((t) => t.category && t.numbers.length));
  });

  it('publishes changes we read in full', async () => {
    const xml = await requestDbTimetable(`/fchg/${EVA}`);
    const changes = readTrains(xml);
    const at = (name: string) =>
      changes
        .flatMap((t: RawTrain) => [t.events.ar, t.events.dp])
        .filter((event) => event?.at[name]).length;
    assert.ok(changes.length > 0);
    assert.equal(changes.length, count(xml, /<s id=/g));
    // The names that times, platforms and cancellations are read from.
    for (const name of ['ct', 'cp', 'cs'])
      assert.equal(at(name), count(xml, new RegExp(`<(?:ar|dp)\\b[^>]*\\s${name}="[^"]`, 'g')));
    assert.ok(at('ct') > 0, 'no expected times');
    // Reasons and disruptions, and that they still come as numbers and words.
    const notes = changes.flatMap((t) => [
      ...t.messages,
      ...(t.events.ar?.messages ?? []),
      ...(t.events.dp?.messages ?? []),
    ]);
    assert.equal(notes.length, count(xml, /<m /g));
    assert.ok(notes.filter((m) => m.t === 'd').every((m) => /^\d+$/.test(m.c)));
    assert.ok(notes.filter((m) => m.t === 'h').every((m) => /^[A-ZÄÖÜ_]+$/.test(m.cat)));
  });

  it('gives a train its number, line and way', async () => {
    const { trains, train, want } = await someDeparture();
    assert.equal(matchTrain(trains, 'dp', want)?.id, train.id);
  });

  it('answers for a real train end to end', async () => {
    const { train, want } = await someDeparture();
    const at = dbInstant(want.time, new Date())!;
    const found = await lookUpTrain(HANNOVER, 'dp', { ...want, at });
    assert.ok(found?.kind === 'live');
    assert.equal(found.train.id, train.id);
    assert.ok(found.event.platform);
  });

  it('fills a departure board on its own', async () => {
    const board = await liveBoard([], HANNOVER);
    assert.ok(board?.length);
    assert.ok(board.every((d) => d.line && d.headsign && d.scheduled));
  });
});

/**
 * The DB timetable endpoint as it is today. It is no documented public API, so
 * this is how a change to it is noticed. Needs the network: `npm run test:db`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { requestDbTimetable } from './live.ts';
import { dbTime, findPlatform, lookUpPlatform } from './platforms.ts';

const skip = process.env.DB_LIVE ? false : 'set DB_LIVE=1 to call Deutsche Bahn';
/** Hannover Hbf: busy enough to have trains at any hour. */
const EVA = '8000152';
const get = (path: string) => requestDbTimetable(path, AbortSignal.timeout(20_000));

/** A real departure in the coming hour, read without the code under test. */
async function someDeparture() {
  const next = dbTime(new Date(Date.now() + 3600_000));
  const xml = await get(`/plan/${EVA}/${next.slice(0, 6)}/${next.slice(6, 8)}`);
  for (const [, body] of xml.matchAll(/<s id="[^"]+"[^>]*>([\s\S]*?)<\/s>/g)) {
    const category = /<tl\b[^>]*\sc="([^"]+)"/.exec(body)?.[1];
    const number = /<tl\b[^>]*\sn="([^"]+)"/.exec(body)?.[1];
    const event = /<dp\b[^>]*>/.exec(body)?.[0] ?? '';
    const value = (name: string) => new RegExp(`\\s${name}="([^"]+)"`).exec(event)?.[1];
    const time = value('pt');
    const platform = value('pp');
    const bound = value('ppth')?.split('|').at(-1);
    if (!category || !number || !time || !platform || !bound) continue;
    const line = value('l') ? category + value('l')!.replace(category, '') : category + number;
    return { xml, platform, train: { line, time, towards: [bound] } };
  }
  return assert.fail('no departure with a platform in the timetable');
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
    assert.match(await get('/station/Minden(Westf)'), /eva="8000252"/);
    assert.match(await get('/station/8000252'), /name="Minden\(Westf\)"/);
  });

  it('publishes a timetable we can read a platform from', async () => {
    const { xml, platform, train } = await someDeparture();
    assert.equal(findPlatform(xml, 'dp', train)?.platform, platform);
  });

  it('publishes a change list', async () => {
    assert.match(await get(`/fchg/${EVA}`), /<timetable\b/);
  });

  it('answers for a real train end to end', async () => {
    const { train } = await someDeparture();
    const [yy, mm, dd, hh, min] = train.time.match(/\d\d/g)!.map(Number);
    // German time is UTC+1 or +2; take whichever reads back as DB wrote it.
    const at = [1, 2]
      .map((offset) => new Date(Date.UTC(2000 + yy, mm - 1, dd, hh - offset, min)))
      .find((date) => dbTime(date) === train.time)!;
    const station = { name: 'Hannover Hbf', lon: 9.741, lat: 52.3766 };
    const found = await lookUpPlatform(station, 'dp', { ...train, at });
    assert.ok(found?.track);
    assert.equal(found.usual, false);
  });
});

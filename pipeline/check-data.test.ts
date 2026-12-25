import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missingSources } from './check-data.ts';
import { archive, feeds } from './diversions.ts';

test('a build is whole only if every upstream had something to say', () => {
  const work = mkdtempSync(join(tmpdir(), 'check-data-'));
  const build = join(work, 'build');
  const write = (name: string, data: unknown) =>
    writeFileSync(join(build, name), JSON.stringify(data));
  try {
    const timetables = feeds.map((feed) => `${feed} timetable`);
    assert.deepEqual(missingSources(work), [
      'construction plan',
      ...timetables,
      'coach network',
      'bus network',
    ]);

    mkdirSync(build);
    write('closures.json', { day: '2026-12-22', closures: [{}] });
    // What coach.ts leaves when the feed is down.
    write('coach.json', { lines: [], stops: [], publishers: [] });
    write('bus-meta.json', { lines: [], stops: [] });
    assert.deepEqual(missingSources(work), [...timetables, 'coach network', 'bus network']);

    write('coach.json', { lines: [{}], stops: [{}], publishers: ['FlixBus'] });
    write('bus-meta.json', { lines: [{}], stops: [{}] });
    for (const feed of feeds) write(archive(feed, '2026-12-22').split('/').pop()!, {});
    assert.deepEqual(missingSources(work), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

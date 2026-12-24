import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  auditStopIds,
  loadFeedStops,
  parseStopIds,
  readRemoteZipMember,
  type FeedStops,
} from './stop-id-audit.ts';

const feeds: Record<string, FeedStops> = {
  'de-DELFI': new Set(['de:1:10', 'de:1:11_G', 'de:1:12::1']),
  'ch-old': 'gone',
};
const load = (feed: string) =>
  feeds[feed] ? Promise.resolve(feeds[feed]) : Promise.reject(new Error('HTTP 500'));

test('a dead platform id is repaired to its station, under either spelling', async () => {
  const audit = await auditStopIds(
    [
      ['alive', 'de-DELFI_de:1:12::1'],
      ['platform', 'de-DELFI_de:1:10::4'],
      ['grouped', 'de-DELFI_de:1:11:0:2'],
      ['dead', 'de-DELFI_de:1:99::1'],
      ['closed', 'ch-old_8500'],
      ['unmatched', ''],
      ['ambiguous', '#ambiguous'],
      ['unread', 'de-VBN_1'],
    ],
    load,
  );
  assert.deepEqual(
    [...audit.repaired],
    [
      ['platform', 'de-DELFI_de:1:10'],
      ['grouped', 'de-DELFI_de:1:11_G'],
    ],
  );
  assert.deepEqual(
    [...audit.dead],
    [
      ['dead', 'de-DELFI_de:1:99::1'],
      ['closed', 'ch-old_8500'],
    ],
  );
  assert.equal(audit.checked, 5);
  assert.deepEqual(audit.gone, ['ch-old (1 ids)']);
  assert.deepEqual(audit.unchecked, ['de-VBN: HTTP 500']);
});

test('a stop list missing much of the cache is not believed', async () => {
  const ids = Array.from({ length: 60 }, (_, i): [string, string] => [`n${i}`, `de-DELFI_x${i}`]);
  const audit = await auditStopIds(ids, load);
  assert.equal(audit.dead.size, 0);
  assert.equal(audit.checked, 0);
  assert.match(audit.unchecked[0], /60 of 60/);
});

test('stop ids are read from whichever column holds them', () => {
  const csv = '\uFEFF"stop_name","stop_id"\r\n"Hbf, Nord","de:1:10"\r\n';
  assert.deepEqual([...parseStopIds(Buffer.from(csv))], ['de:1:10']);
});

/** One deflated member in a zip, served by range. */
function server(text: string) {
  const name = Buffer.from('stops.txt');
  const body = deflateRawSync(Buffer.from(text));
  const local = Buffer.alloc(30);
  local.writeUInt16LE(name.length, 26);
  const directory = Buffer.alloc(46);
  directory.writeUInt16LE(8, 10);
  directory.writeUInt32LE(body.length, 20);
  directory.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + body.length, 16);
  const zip = Buffer.concat([local, name, body, directory, name, end]);
  return ((_url, init) => {
    const range = (init!.headers as Record<string, string>).Range.slice('bytes='.length);
    const [from, to] = range.split('-').map(Number);
    const part = range.startsWith('-') ? zip.subarray(-to) : zip.subarray(from, to + 1);
    return Promise.resolve(new Response(new Uint8Array(part), { status: 206 }));
  }) as typeof fetch;
}

test('one member of a remote zip is read by ranges', async () => {
  const member = await readRemoteZipMember('https://x/a.zip', 'stops.txt', server('stop_id\n1\n'));
  assert.equal(member?.toString(), 'stop_id\n1\n');
});

test('a missing archive is null, and a server ignoring ranges is an error', async () => {
  const answer = (status: number) =>
    (() => Promise.resolve(new Response('', { status }))) as typeof fetch;
  assert.equal(await readRemoteZipMember('https://x/a.zip', 'stops.txt', answer(404)), null);
  await assert.rejects(
    readRemoteZipMember('https://x/a.zip', 'stops.txt', answer(200)),
    /HTTP 200/,
  );
});

test('a missing file means a gone feed only if the router agrees', async () => {
  const get = (api: Response) =>
    ((url: string) =>
      Promise.resolve(
        url.includes('/gtfs/') ? new Response('', { status: 404 }) : api,
      )) as typeof fetch;
  const unknown = Response.json({ error: 'unknown feed id "ch-old"' }, { status: 404 });
  assert.equal(await loadFeedStops('ch-old', '1', get(unknown)), 'gone');
  await assert.rejects(loadFeedStops('ch-old', '1', get(Response.json({}))), /not dropped/);
});

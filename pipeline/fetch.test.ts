import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type RequestListener } from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runFetch(env: Record<string, string>): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync('bash', ['pipeline/fetch.sh'], {
      env: {
        ...process.env,
        CI: '1',
        REGION: 'germany',
        FETCH_RETRY: '0',
        FETCH_RETRY_DELAY: '0',
        ...env,
      },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

async function withServer(
  handler: RequestListener,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('downloads into a temp file, atomically moves to DEST, and handles 304 and 200 updates', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'ortm-fetch-'));
  let mode: 'cold' | '304' | 'updated' = 'cold';
  let sawIfModifiedSince = false;

  try {
    await withServer(
      (req, res) => {
        if (req.headers['if-modified-since']) {
          sawIfModifiedSince = true;
        }
        if (mode === '304') {
          res.writeHead(304);
          res.end();
          return;
        }
        const body = mode === 'cold' ? 'pbf-v1' : 'pbf-v2-newer';
        const lastModified =
          mode === 'cold' ? 'Mon, 01 Jan 2024 00:00:00 GMT' : 'Tue, 02 Jan 2024 00:00:00 GMT';
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Last-Modified': lastModified,
        });
        res.end(body);
      },
      async (baseUrl) => {
        const dest = join(workDir, 'germany-latest.osm.pbf');
        const env = {
          WORK_DIR: workDir,
          FETCH_URL: `${baseUrl}/germany-latest.osm.pbf`,
        };

        // 1. Cold download
        const cold = await runFetch(env);
        assert.equal(cold.code, 0, cold.stderr);
        assert.equal(readFileSync(dest, 'utf8'), 'pbf-v1');
        assert.deepEqual(readdirSync(workDir), ['germany-latest.osm.pbf']);

        // 2. Conditional 304 Not Modified preserves cached file
        mode = '304';
        sawIfModifiedSince = false;
        const unchanged = await runFetch(env);
        assert.equal(unchanged.code, 0, unchanged.stderr);
        assert.equal(sawIfModifiedSince, true);
        assert.match(unchanged.stdout, /up to date \(HTTP 304\)/);
        assert.equal(readFileSync(dest, 'utf8'), 'pbf-v1');
        assert.deepEqual(readdirSync(workDir), ['germany-latest.osm.pbf']);

        // 3. Conditional 200 replaces cached file atomically
        mode = 'updated';
        const updated = await runFetch(env);
        assert.equal(updated.code, 0, updated.stderr);
        assert.equal(readFileSync(dest, 'utf8'), 'pbf-v2-newer');
        assert.deepEqual(readdirSync(workDir), ['germany-latest.osm.pbf']);
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('falls back to cached DEST with a warning on HTTP error or timeout, and fails without cache', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'ortm-fetch-fail-'));
  let mode: 'error' | 'hang' = 'error';

  try {
    await withServer(
      (_req, res) => {
        if (mode === 'error') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Service Unavailable');
          return;
        }
        // Hang past FETCH_MAX_TIME to simulate a stalled Geofabrik transfer.
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write('partial');
        setTimeout(() => {
          if (!res.destroyed) res.end();
        }, 5000).unref();
      },
      async (baseUrl) => {
        const dest = join(workDir, 'germany-latest.osm.pbf');
        const env = {
          WORK_DIR: workDir,
          FETCH_URL: `${baseUrl}/germany-latest.osm.pbf`,
          FETCH_MAX_TIME: '1',
        };

        // Cold failure with no cached extract must fail and leave no file behind.
        const coldFail = await runFetch(env);
        assert.notEqual(coldFail.code, 0);
        assert.match(coldFail.stderr, /no cached extract exists/);
        assert.deepEqual(readdirSync(workDir), []);

        // Seed a cached extract; 503 error must fall back cleanly.
        writeFileSync(dest, 'cached-pbf-bytes');
        const errFallback = await runFetch(env);
        assert.equal(errFallback.code, 0, errFallback.stderr);
        assert.match(errFallback.stderr, /falling back to cached/);
        assert.equal(readFileSync(dest, 'utf8'), 'cached-pbf-bytes');
        assert.deepEqual(readdirSync(workDir), ['germany-latest.osm.pbf']);

        // Stalled transfer hitting --max-time must also fall back cleanly.
        mode = 'hang';
        const timeoutFallback = await runFetch(env);
        assert.equal(timeoutFallback.code, 0, timeoutFallback.stderr);
        assert.match(timeoutFallback.stderr, /falling back to cached/);
        assert.equal(readFileSync(dest, 'utf8'), 'cached-pbf-bytes');
        assert.deepEqual(readdirSync(workDir), ['germany-latest.osm.pbf']);
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('an extract stands in for the source it was made from', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'ortm-fetch-stamp-'));
  const made = new Date('2024-01-01T00:00:00Z');
  let status = 304;
  let since: string | undefined;
  try {
    mkdirSync(join(workDir, 'extract'));
    const stamp = join(workDir, 'extract/source-stamp');
    writeFileSync(stamp, 'germany\n');
    utimesSync(stamp, made, made);
    await withServer(
      (req, res) => {
        since = req.headers['if-modified-since'];
        res.writeHead(status);
        res.end(status === 200 ? 'pbf' : undefined);
      },
      async (baseUrl) => {
        const env = { WORK_DIR: workDir, FETCH_URL: `${baseUrl}/x.osm.pbf` };
        // Unchanged upstream, or upstream down: carry on with the extract.
        for (status of [304, 503]) {
          const kept = await runFetch(env);
          assert.equal(kept.code, 0, kept.stderr);
          assert.equal(since, made.toUTCString());
          assert.deepEqual(readdirSync(workDir), ['extract']);
        }
        // Another region's extract stands in for nothing.
        const other = await runFetch({ ...env, REGION: 'niedersachsen' });
        assert.notEqual(other.code, 0);
        assert.equal(since, undefined);

        status = 200;
        assert.equal((await runFetch(env)).code, 0);
        assert.deepEqual(readdirSync(workDir), ['extract', 'germany-latest.osm.pbf']);
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

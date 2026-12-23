/**
 * The disruption proxy: DB InfraGO's unplanned disruptions, for a browser.
 *
 * strecken.info answers only its own origin, so the map cannot ask it. This
 * reads it at most once a minute, places each disruption on the track and
 * serves the result. See docs/disruptions.md.
 *
 * Runs on Node's type stripping with no dependencies.
 */
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildRailGraph } from '../pipeline/lib/railpath.ts';
import type { Disruption, DisruptionFeed } from '../shared/disruptions.ts';
import { unpackWay, type PackedNetwork } from '../shared/disruption-network.ts';
import { readFeed, REGIONS } from '../shared/strecken.ts';
import { cached, type Reading } from './cache.ts';
import { normalise, type Network, type RawDisruption } from './normalise.ts';

export const readDisruptions = () =>
  readFeed<RawDisruption>('stoerungen', {
    baustellenAktiv: false,
    baustellenNurTotalsperrung: false,
    streckenruhenAktiv: false,
    stoerungenAktiv: true,
    wirkungsdauer: 0,
    zeitraum: { type: 'ROLLIEREND', stunden: 2 },
    regionalbereiche: REGIONS,
    streckennummern: [],
    betriebsstellen: [],
  });

export function parseNetwork(gzipped: Buffer): Network {
  const packed = JSON.parse(gunzipSync(gzipped).toString()) as PackedNetwork;
  if (packed.version !== 1) throw new Error(`unknown network version ${String(packed.version)}`);
  return { points: packed.points, graph: buildRailGraph(packed.ways.map(unpackWay)) };
}

export function createFeed(
  read: () => Promise<RawDisruption[]>,
  network: () => Network | null,
  options?: Parameters<typeof cached>[1],
): () => Promise<DisruptionFeed | null> {
  const reading = cached(read, options);
  // Routing is redone only when the records or the track under them change.
  let done: { from: Reading<RawDisruption[]>; on: Network | null; feed: DisruptionFeed };
  return async () => {
    const raw = await reading();
    if (!raw) return null;
    const on = network();
    if (done?.from !== raw || done.on !== on) {
      const disruptions = raw.value.flatMap((r): Disruption[] => {
        try {
          const d = normalise(r, on);
          return d ? [d] : [];
        } catch (err) {
          console.error(`skipping record ${r?.key}:`, err);
          return [];
        }
      });
      done = { from: raw, on, feed: { fetchedAt: raw.fetchedAt.toISOString(), disruptions } };
    }
    return done.feed;
  };
}

export function createApp(
  feed: () => Promise<DisruptionFeed | null>,
  allowedOrigins: string[],
): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      const json = Buffer.from(JSON.stringify(body));
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Origin, Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        ...headers,
      });
      res.end(req.method === 'HEAD' ? undefined : gzip ? gzipSync(json) : json);
    };

    const origin = req.headers.origin;
    const cors: Record<string, string> =
      origin && allowedOrigins.includes(origin) ? { 'Access-Control-Allow-Origin': origin } : {};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
    }
    const path = req.url?.split('?')[0];
    // Liveness only. Failing this while DB is down would restart the container
    // and throw away the last good answer.
    if (path === '/healthz') return send(200, { ok: true });
    if (path !== '/disruptions') return send(404, { error: 'not found' });
    feed().then(
      (body) =>
        body
          ? send(200, body, { ...cors, 'Cache-Control': 'public, max-age=30' })
          : send(503, { error: 'no reading from strecken.info yet' }, cors),
      (err) => {
        console.error(err);
        send(500, { error: 'internal error' }, cors);
      },
    );
  });
}

function main(): void {
  const port = Number(process.env.PORT ?? 8080);
  const origins = (process.env.ALLOWED_ORIGINS ?? 'https://jnslmk.github.io').split(',');
  const url =
    process.env.NETWORK_URL ??
    'https://jnslmk.github.io/OpenRailTransitmap/disruption-network.json.gz';

  let network: Network | null = null;
  let etag = '';
  // The map is rebuilt nightly. Until a first file arrives, disruptions are
  // placed only where DB sends coordinates.
  const loadNetwork = async () => {
    let wait = 6 * 3_600_000;
    try {
      const res = await fetch(url, {
        headers: etag ? { 'If-None-Match': etag } : {},
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status !== 304) {
        if (!res.ok) throw new Error(`responded ${res.status}`);
        network = parseNetwork(Buffer.from(await res.arrayBuffer()));
        etag = res.headers.get('etag') ?? '';
        console.log(`network: ${Object.keys(network.points).length} operating points`);
      }
    } catch (err) {
      console.error(`network file not loaded: ${(err as Error).message}`);
      wait = 300_000;
    }
    setTimeout(() => void loadNetwork(), wait).unref();
  };

  void loadNetwork();
  const server = createApp(
    createFeed(readDisruptions, () => network),
    origins,
  );
  server.listen(port, () => console.log(`listening on :${port}`));
  // As PID 1 in a container Node ignores SIGTERM unless told otherwise.
  process.on('SIGTERM', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

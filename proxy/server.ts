/**
 * The disruption proxy: DB InfraGO's unplanned disruptions, for a browser.
 *
 * strecken.info answers only its own origin, so the map cannot ask it. This
 * reads it at most once a minute, places each disruption on the track and
 * serves the result. See docs/disruptions.md.
 *
 * It also hands on VBN's live tram delays, which come over plain HTTP that the
 * map's HTTPS page may not fetch. See docs/live-data.md.
 *
 * Runs on Node's type stripping with no dependencies.
 */
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  createBikeRouteService,
  createBikeRouteServiceFromEnv,
  handleBikeRouteHttp,
  type BikeRouteService,
} from './bike-route.ts';
import {
  createFareQuoteService,
  parseFareQuoteRequest,
  type FareQuoteService,
} from './fare-quotes.ts';
import { buildRailGraph } from '../pipeline/lib/railpath.ts';
import type {
  Disruption,
  DisruptionBypassesResponse,
  DisruptionFeed,
} from '../shared/disruptions.ts';
import { unpackWay, type PackedNetwork } from '../shared/disruption-network.ts';
import { readFeed, REGIONS } from '../shared/strecken.ts';
import { VBN_MAX_TRIPS, type VbnTripUpdates } from '../shared/vbn.ts';
import { cached, type Reading } from './cache.ts';
import { createOpenStation, type StationSource } from './openstation.ts';
import { createDbApi, parseTimetablePath, type DbApiService, type StadaIndex } from './db-api.ts';
import {
  createTrainPositionLookup,
  parsePositionQuery,
  type TrainPositionLookup,
} from './train-position.ts';
import { readVbnFeed, type VbnFeed } from './vbn.ts';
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
  return {
    points: packed.points,
    names: packed.names,
    graph: buildRailGraph(packed.ways.map(unpackWay)),
  };
}

export function createFeed(
  read: () => Promise<RawDisruption[]>,
  network: () => Network | null,
  options?: Parameters<typeof cached>[1] & { stada?: () => Promise<StadaIndex | null> },
): () => Promise<DisruptionFeed | null> {
  const reading = cached(read, options);
  // Routing is redone only when the records, track, or StaDa index change.
  let done: {
    from: Reading<RawDisruption[]>;
    on: Network | null;
    stada: StadaIndex | null;
    feed: DisruptionFeed;
  };
  return async () => {
    const [raw, stada] = await Promise.all([
      reading(),
      options?.stada ? options.stada().catch(() => null) : Promise.resolve(null),
    ]);
    if (!raw) return null;
    const on = network();
    if (done?.from !== raw || done.on !== on || done.stada !== stada) {
      const disruptions = raw.value.flatMap((r): Disruption[] => {
        try {
          const d = normalise(r, on, stada);
          return d ? [d] : [];
        } catch (err) {
          console.error(`skipping record ${r?.key}:`, err);
          return [];
        }
      });
      done = {
        from: raw,
        on,
        stada,
        feed: { fetchedAt: raw.fetchedAt.toISOString(), disruptions },
      };
    }
    return done.feed;
  };
}

export function createVbn(
  read: () => Promise<VbnFeed>,
  options?: Parameters<typeof cached>[1],
): (ids: string[]) => Promise<VbnTripUpdates | null> {
  const reading = cached(read, { ttlMs: 30_000, ...options });
  return async (ids) => {
    const feed = (await reading())?.value;
    if (!feed) return null;
    const trips = ids.flatMap((id) => {
      const update = feed.trips.get(id);
      return update ? [[id, update] as const] : [];
    });
    return { timestamp: feed.timestamp.toISOString(), trips: Object.fromEntries(trips) };
  };
}

const EVA_RE = /^\d{7}$/;
const FARE_QUOTE_BODY_LIMIT = 128 * 1024;
const FARE_QUOTE_TIMEOUT_MS = 10_000;

function readBody(req: import('node:http').IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer | string) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += bytes.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) {
        chunks.push(bytes);
      }
    });
    req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('request aborted')));
  });
}

export function createApp(
  feed: () => Promise<DisruptionFeed | null>,
  allowedOrigins: string[],
  vbn?: ReturnType<typeof createVbn>,
  dbApi: DbApiService = createDbApi(null),
  stations: StationSource = createOpenStation(),
  fareQuotes: FareQuoteService = createFareQuoteService(),
  trainPositions: TrainPositionLookup = createTrainPositionLookup(),
  bikeRoute: BikeRouteService = createBikeRouteService(null),
): Server {
  return createServer((req, res) => {
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const sendBody = (
      status: number,
      contentType: string,
      body: string,
      headers: Record<string, string>,
    ) => {
      res.writeHead(status, {
        'Content-Type': `application/${contentType}; charset=utf-8`,
        'Cache-Control': 'no-store',
        Vary: 'Origin, Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        ...headers,
      });
      const bytes = Buffer.from(body);
      res.end(req.method === 'HEAD' ? undefined : gzip ? gzipSync(bytes) : bytes);
    };
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      sendBody(status, 'json', JSON.stringify(body), headers);

    const origin = req.headers.origin;
    const allowedOrigin = !!origin && allowedOrigins.includes(origin);
    const cors: Record<string, string> = allowedOrigin
      ? { 'Access-Control-Allow-Origin': origin }
      : {};
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'OPTIONS') {
      if (path !== '/fare-quotes') {
        return send(405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
      }
      if (!allowedOrigin) return send(403, { error: 'origin not allowed' });
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin, Accept-Encoding',
      });
      return res.end();
    }

    if (path === '/fare-quotes') {
      if (req.method !== 'POST') {
        return send(405, { error: 'method not allowed' }, { Allow: 'POST, OPTIONS', ...cors });
      }
      if (origin && !allowedOrigin) {
        req.resume();
        return send(403, { error: 'origin not allowed' });
      }
      const contentType = req.headers['content-type'];
      if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
        req.resume();
        return send(415, { error: 'expected application/json' }, cors);
      }
      void (async () => {
        let body: string | null;
        try {
          body = await readBody(req, FARE_QUOTE_BODY_LIMIT);
        } catch (err) {
          console.error(err);
          if (!res.headersSent) send(400, { error: 'could not read request body' }, cors);
          return;
        }
        if (body === null) {
          return send(413, { error: 'request body too large' }, cors);
        }
        let raw: unknown;
        try {
          raw = JSON.parse(body);
        } catch {
          return send(400, { error: 'invalid JSON' }, cors);
        }
        const parsed = parseFareQuoteRequest(raw);
        if (!parsed) return send(400, { error: 'invalid fare quote request' }, cors);

        const controller = new AbortController();
        const timeout = setTimeout(() => {
          controller.abort(new Error('fare quote timeout'));
        }, FARE_QUOTE_TIMEOUT_MS);
        const onClose = () => {
          if (!res.writableEnded) controller.abort(new Error('client closed'));
        };
        res.once('close', onClose);
        try {
          const quotes = await fareQuotes.quote(parsed, controller.signal);
          send(200, quotes, cors);
        } catch (err) {
          console.error(err);
          if (!res.destroyed) send(502, { error: 'fare source unavailable' }, cors);
        } finally {
          clearTimeout(timeout);
          res.off('close', onClose);
        }
      })();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
    }
    // Liveness only. Failing this while DB is down would restart the container
    // and throw away the last good answer.
    if (path === '/healthz') {
      return send(200, {
        ok: true,
        dbApiConfigured: dbApi.configured,
        bikeRoutingConfigured: bikeRoute.configured,
      });
    }
    if (path === '/bike-route') {
      handleBikeRouteHttp(req, res, url, bikeRoute, origin, allowedOrigin, cors, send);
      return;
    }
    if (path === '/train-position') {
      const query = parsePositionQuery(url.searchParams);
      if (!query) return send(400, { error: 'invalid train position query' }, cors);
      return void trainPositions(query).then(
        (position) =>
          send(
            200,
            { position },
            {
              ...cors,
              'Cache-Control': position ? 'public, max-age=15' : 'no-store',
            },
          ),
        (err) => {
          console.error(err);
          send(502, { error: 'train position unavailable' }, cors);
        },
      );
    }
    const serve = <T>(
      reading: Promise<T | null>,
      missing: string,
      success: (value: T) => void,
      missingStatus = 503,
    ) =>
      reading.then(
        (body) => (body ? success(body) : send(missingStatus, { error: missing }, cors)),
        (err) => {
          console.error(err);
          send(500, { error: 'internal error' }, cors);
        },
      );
    const cachedJson = (body: unknown, seconds: number) =>
      send(200, body, { ...cors, 'Cache-Control': `public, max-age=${seconds}` });
    const feedJson = (body: unknown) => cachedJson(body, 30);
    if (path === '/disruptions')
      return void serve(feed(), 'no reading from strecken.info yet', feedJson);
    if (path === '/disruptions/bypasses') {
      const id = url.searchParams.get('id');
      return void serve(
        feed().then((body): DisruptionBypassesResponse | null => {
          if (!body) return null;
          const bypasses: DisruptionBypassesResponse['bypasses'] = {};
          for (const d of body.disruptions) {
            if (id && d.id !== id) continue;
            if (d.bypasses?.length) bypasses[d.id] = d.bypasses;
          }
          return { fetchedAt: body.fetchedAt, bypasses };
        }),
        'no reading from strecken.info yet',
        feedJson,
      );
    }
    if (path === '/trip-updates' && vbn) {
      const ids = url.searchParams.get('trips')?.split(',').filter(Boolean) ?? [];
      if (!ids.length || ids.length > VBN_MAX_TRIPS) {
        return send(400, { error: `name 1 to ${VBN_MAX_TRIPS} trips` }, cors);
      }
      return void serve(vbn(ids), 'no reading from VBN yet', feedJson);
    }
    if (path === '/stations') {
      const raw = url.searchParams.get('evas') ?? '';
      const evas = [
        ...new Set(
          raw
            .split(',')
            .map((e) => e.trim())
            .filter((e) => EVA_RE.test(e)),
        ),
      ].slice(0, 20);
      if (!evas.length) return send(400, { error: 'invalid or missing evas parameter' }, cors);
      return void serve(stations.getStations(evas), 'OpenStation data unavailable', (matches) =>
        cachedJson({ stations: matches }, 60),
      );
    }
    const stationMatch = /^\/stations\/([^/]+)$/.exec(path);
    if (stationMatch) {
      const eva = stationMatch[1];
      if (!EVA_RE.test(eva)) return send(400, { error: 'invalid EVA station number' }, cors);
      return void serve(stations.getStations([eva]), 'OpenStation data unavailable', (matches) =>
        matches[eva]
          ? cachedJson(matches[eva], 60)
          : send(404, { error: 'station not found' }, cors),
      );
    }
    if (path.startsWith('/timetables/')) {
      if (!dbApi.configured) {
        return send(503, { error: 'DB API credentials not configured', configured: false }, cors);
      }
      const subpath = path.slice('/timetables'.length);
      if (!parseTimetablePath(subpath)) {
        return send(400, { error: 'invalid timetable path' }, cors);
      }
      return void serve(dbApi.getTimetable(subpath), 'DB Timetables unavailable', (result) =>
        sendBody(result.status, 'xml', result.body, {
          ...cors,
          'Cache-Control': result.status === 200 ? 'public, max-age=30' : 'no-store',
        }),
      );
    }
    send(404, { error: 'not found' });
  });
}

function main(): void {
  const port = Number(process.env.PORT ?? 8080);
  const origins = (process.env.ALLOWED_ORIGINS ?? 'https://jnslmk.github.io').split(',');
  const url =
    process.env.NETWORK_URL ??
    'https://jnslmk.github.io/OpenRailTransitmap/disruption-network.json.gz';

  const clientId = process.env.DB_CLIENT_ID?.trim() ?? '';
  const apiKey = process.env.DB_API_KEY?.trim() ?? '';
  const dbApi = createDbApi(
    clientId && apiKey
      ? {
          clientId,
          apiKey,
          baseUrl: process.env.DB_API_BASE?.trim() || undefined,
        }
      : null,
  );
  console.log(
    `db-api: ${dbApi.configured ? 'configured (StaDa, Timetables)' : 'disabled (DB_CLIENT_ID / DB_API_KEY unset)'}`,
  );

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

  const bikeRoute = createBikeRouteServiceFromEnv(process.env);
  console.log(
    `bike-routing: ${bikeRoute.configured ? `configured (${process.env.BROUTER_URL})` : 'disabled (BROUTER_URL unset)'}`,
  );

  void loadNetwork();
  const stations = createOpenStation();
  void stations.getStations([]);
  const server = createApp(
    createFeed(readDisruptions, () => network, {
      stada: dbApi.configured ? () => dbApi.getStadaIndex() : undefined,
    }),
    origins,
    createVbn(readVbnFeed),
    dbApi,
    stations,
    createFareQuoteService(),
    createTrainPositionLookup(),
    bikeRoute,
  );
  server.listen(port, () => console.log(`listening on :${port}`));
  // As PID 1 in a container Node ignores SIGTERM unless told otherwise.
  process.on('SIGTERM', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

/**
 * Standalone hardened HTTP proxy for BRouter bike routing.
 *
 * Operators can either deploy this container separately from `proxy/server.ts`
 * (recommended, e.g. behind `https://bike-api.lemke.dev`) or set `BROUTER_URL`
 * on `proxy/server.ts` to mount `/bike-route` alongside existing rail routes.
 */

import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  createBikeRouteServiceFromEnv,
  handleBikeRouteHttp,
  type BikeRouteService,
} from './bike-route.ts';

export function createBikeApp(
  bikeRoute: BikeRouteService,
  allowedOrigins: string[],
): Server {
  return createServer((req, res) => {
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Origin, Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        ...headers,
      });
      const bytes = Buffer.from(JSON.stringify(body));
      res.end(req.method === 'HEAD' ? undefined : gzip ? gzipSync(bytes) : bytes);
    };

    const origin = req.headers.origin;
    const allowedOrigin = !!origin && allowedOrigins.includes(origin);
    const cors: Record<string, string> = allowedOrigin
      ? { 'Access-Control-Allow-Origin': origin }
      : {};
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
    }
    if (url.pathname === '/healthz') {
      return send(200, { ok: true, bikeRoutingConfigured: bikeRoute.configured });
    }
    if (url.pathname !== '/bike-route') {
      return send(404, { error: 'not found' });
    }
    handleBikeRouteHttp(req, res, url, bikeRoute, origin, allowedOrigin, cors, send);
  });
}

function main(): void {
  const port = Number(process.env.PORT ?? 8080);
  const origins = (process.env.ALLOWED_ORIGINS ?? 'https://jnslmk.github.io').split(',');
  const bikeRoute = createBikeRouteServiceFromEnv(process.env);
  console.log(
    `bike-routing: ${bikeRoute.configured ? `configured (${process.env.BROUTER_URL})` : 'disabled (BROUTER_URL unset)'}`,
  );
  const server = createBikeApp(bikeRoute, origins);
  server.listen(port, () => console.log(`bike proxy listening on :${port}`));
  process.on('SIGTERM', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

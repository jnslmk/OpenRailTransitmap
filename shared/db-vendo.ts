/**
 * Deutsche Bahn Vendo mobile API transport.
 *
 * `app.services-bahn.de` classifies the TLS ClientHello and blocks Node's
 * default `supported_groups` order with HTTP 452 `OPS_BLOCKED`. A scoped agent
 * with P-256 first gets through while keeping certificate verification and
 * HTTP/1.1. The order is a workaround, not a guarantee:
 * https://github.com/public-transport/db-vendo-client/issues/46
 *
 * Requests use Node's `https` module because fetch/undici does not allow the
 * same TLS curve ordering alongside the required HTTP/1.1 transport options.
 */
import { randomUUID } from 'node:crypto';
import { Agent, request as httpsRequest } from 'node:https';

export const DB_BASE = 'https://app.services-bahn.de/mob';
export const DB_USER_AGENT = 'DBNavigator/24.10.0';
export const DB_TLS_GROUPS = 'P-256:P-384:X25519';

export function createDbAgent(): Agent {
  return new Agent({
    keepAlive: true,
    ALPNProtocols: ['http/1.1'],
    ecdhCurve: DB_TLS_GROUPS,
  });
}

const dbAgent = createDbAgent();

function dbHeaders(contentType: string): Record<string, string> {
  return {
    Accept: contentType,
    'Content-Type': contentType,
    'X-Correlation-ID': `${randomUUID()}_${randomUUID()}`,
    'User-Agent': DB_USER_AGENT,
  };
}

export interface DbPostResult {
  status: number;
  body: string;
}

export function dbPost(
  path: string,
  contentType: string,
  payload: unknown,
  signal: AbortSignal,
): Promise<DbPostResult> {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      `${DB_BASE}${path}`,
      {
        method: 'POST',
        agent: dbAgent,
        headers: {
          ...dbHeaders(contentType),
          'Content-Length': Buffer.byteLength(body),
        },
        signal,
      },
      (res) => {
        res.setEncoding('utf8');
        let text = '';
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

export function closeDbTransport(): void {
  dbAgent.destroy();
}
